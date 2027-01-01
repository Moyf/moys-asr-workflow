(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const paths = {
    book: "M12 6C8 3 4 4 2 4v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-2 0-6-1-10 2v14",
    search: "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM16 16l6 6",
    undo: "M9 5 3 11l6 6M3 11h11q7 0 7 8",
    reset: "M3 4v6h6M4 9a9 9 0 1 1 0 7",
    moon: "M21 14A9 9 0 0 1 10 3 9 9 0 1 0 21 14Z",
    sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    down: "m6 9 6 6 6-6",
    right: "m9 6 6 6-6 6",
    left: "m15 6-6 6 6 6",
    plus: "M12 4v16M4 12h16",
    close: "m6 6 12 12M6 18 18 6",
    edit: "m15 5 4 4M4 15 16.5 2.5a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z",
    merge: "M6 20v-3c0-5 6-4 6-9V3m-4 4 4-4 4 4m2 13v-3c0-5-6-4-6-9",
    split: "M12 21v-4c0-5 6-4 6-9V3m-4 4 4-4 4 4M12 17c0-5-6-4-6-9V3M2 7l4-4 4 4",
    spark: "M10 4Q11 12 19 13 11 14 10 22 9 14 1 13 9 12 10 4ZM19 1v7m-3.5-3.5h7",
    img: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 3-3 6 6M17 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
    wave: "M2 10v4m4-8v12M10 3v18m4-15v12m4-10v8m4-6v4",
    expand: "M4 10V4h6m4 0h6v6M4 14v6h6m10-6v6h-6",
    circle: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Zm-15 0 3.5 3.5 6-7",
    ask: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 7v6m0 4h.01",
    ban: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM5 5l14 14",
    check: "m4 12 5 5L20 6",
    list: "M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2",
    arrow: "M4 12h16m-6-6 6 6-6 6",
    clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2",
  };
  const ic = (name, cls = "") =>
    '<svg class="ico ' + cls + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
  const esc = (v) =>
    String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const btn = (act, label, cls = "", title = "", extra = "") =>
    '<button type="button" class="' +
    cls +
    '" data-act="' +
    act +
    '" ' +
    (title ? 'title="' + esc(title) + '" aria-label="' + esc(title) + '" ' : "") +
    extra +
    ">" +
    label +
    "</button>";
  const icon = (a, i, t, extra = "") => btn(a, ic(i), "icon", t, extra);
  const config = {
    ask: ["待确认", "ask", "warn"],
    yes: ["你已收录", "circle", "green"],
    auto: ["AI 建议收录", "spark", "purple"],
    known: ["词库已收录", "book", "blue"],
    no: ["已排除", "ban", "dim"],
  };
  const types = ["人物", "技能", "地点", "组织", "道具", "其他"];
  const accepted = (x) => ["yes", "auto", "known"].includes(x.g);
  let terms = [],
    id,
    opened,
    q,
    shots,
    lines,
    message,
    stack = [],
    browse = false,
    serial = 0;
  function item(n, t, g, a = [], b = [], why = "", note = "", pic = [], asr = []) {
    return { id: ++serial, n, t, g, a, b, why, note, pic, asr };
  }
  let info,
    options,
    phase = "setup",
    suggestions = [],
    saving = Promise.resolve(),
    dirty = false,
    closing = false,
    changed = false;
  const option = (value, label, selected) =>
    '<option value="' + esc(value) + '" ' + (selected ? "selected" : "") + ">" + esc(label) + "</option>";
  const check = (key, text, on, locked = false) =>
    '<label class="choice"><input type="checkbox" id="' +
    key +
    '" ' +
    (on ? "checked " : "") +
    (locked ? "disabled" : "") +
    ">" +
    esc(text) +
    "</label>";
  const clock = (ms) =>
    [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  function notice(s = "") {
    $("notice").hidden = !s;
    $("notice").textContent = s;
  }
  async function api(action, data = {}) {
    const result = await window.pywebview.api.call(action, data);
    if (!result?.ok) throw new Error(result?.detail || "未完成，请核对本机文件和设置。");
    return result;
  }
  function error(e) {
    const msg = e instanceof Error ? e.message : "连接已中断，请重新打开。";
    if (modal.open && $("errors")) fail(msg);
    else notice(msg);
  }
  function stage(name, label, html, tools = "") {
    phase = name;
    $("stage").hidden = name === "review";
    $("review").hidden = name !== "review";
    $("crumb").textContent = label;
    $("stage").onchange = $("stage").oninput = null;
    $("stage").innerHTML = html;
    $("tools").innerHTML =
      tools + icon("theme", document.documentElement.dataset.theme === "dark" ? "sun" : "moon", "切换深浅主题");
    window.scrollTo(0, 0);
  }
  function destOptions(t) {
    return (
      (t?.dest === "existing" ? option("existing", "沿用词库", true) : "") +
      option("", "仅本期", !t?.dest) +
      options.topics.map((s) => option("topic:" + s, "专题 · " + s, t?.dest === "topic:" + s)).join("") +
      option("*", "全局", t?.dest === "*")
    );
  }
  function destination(t) {
    return (
      '<select aria-label="保存 ' +
      esc(t.n) +
      ' 到" class="dest" data-dest="' +
      t.id +
      '">' +
      destOptions(t) +
      "</select>"
    );
  }
  function schedule() {
    changed = false;
    dirty = true;
    const snapshot = structuredClone({ terms, topics: options.topics });
    const write = saving
      .then(() => api("draft", snapshot))
      .then(() => {
        if (saving !== write) return;
        dirty = false;
        if ($("draftStatus")) $("draftStatus").textContent = "已保存到本机";
      })
      .catch((e) => {
        if (saving !== write) return;
        if ($("draftStatus")) $("draftStatus").textContent = "保存失败";
        error(e);
      });
    saving = write;
  }
  async function flushDraft() {
    if (changed) schedule();
    do {
      const pendingWrite = saving;
      await pendingWrite;
      if (saving === pendingWrite) break;
    } while (true);
    if (dirty) {
      changed = true;
      throw new Error("草稿保存失败，修改仍在窗口中。请检查文件权限后重试。");
    }
  }
  window.flushSeriesAndClose = async () => {
    if (closing) return;
    closing = true;
    document.body.inert = modal.inert = true;
    try {
      await flushDraft();
      await api("close");
    } catch (e) {
      closing = document.body.inert = modal.inert = false;
      error(e);
    }
  };
  function setup(initial = {}) {
    const linked = info.linked || {};
    const has = !!info.media,
      video = has && (info.video ?? !/\.(wav|mp3|m4a|aac|ogg|flac|opus)$/i.test(info.media)),
      multi = !!info.models.length;
    const active = initial.topics || linked.topics || [];
    const model = initial.ai ?? info.providers.find((p) => p.selected)?.id ?? info.providers[0]?.id;
    const profile = info.profiles.find((p) => p.title === initial.title);
    const preferred = info.source ? "none" : initial.asr || (has ? (multi ? "multi" : "single") : "none");
    const profileList = info.profiles.map((p, i) => option(String(i), p.title, profile === p)).join("");
    const saved = info.saved;
    stage(
      "setup",
      "01 准备任务　 /　 02 确认热词　 /　 03 核对字幕",
      '<div class="spread wrap"><div><h2>' +
        esc(info.media || info.source || "从已有字幕开始") +
        '</h2><p class="muted" id="sourceSummary">' +
        esc(
          info.source
            ? "已导入 " + info.source
            : has
              ? "沿用启动器中的媒体、声音轨道和转写模型"
              : "可导入 SRT 或 MOSP。要转写或扫描画面，请先在启动器选择视频。",
        ) +
        "</p></div>" +
        btn("choose", "导入字幕或工程") +
        "</div>" +
        (saved
          ? '<div class="panel"><div class="spread wrap"><div><b>本期已有整理记录 · ' +
            saved.count +
            ' 词</b><p class="muted">' +
            esc(saved.source ? "继续时请先导入 " + saved.source : "可直接恢复本期词表") +
            '</p></div><div class="row">' +
            (saved.final ? btn("restore", "打开定稿") : "") +
            btn("resume", "继续整理") +
            "</div></div></div>"
          : "") +
        '<div class="split"><section class="stack"><h3>系列与背景</h3>' +
        (profileList
          ? '<label class="field">沿用系列设置<select id="profile">' +
            option("", "新系列或单期", !profile) +
            profileList +
            "</select></label>"
          : "") +
        '<label class="field">系列名称<input id="title" maxlength="100" placeholder="例如，咒术回战。单期可以留空" value="' +
        esc(initial.title || "") +
        '"></label>' +
        '<label class="field">补充提示（可选）<textarea id="prompt" maxlength="2000" rows="3" placeholder="作品背景、角色称呼、校对注意事项。请勿填写密钥或链接。">' +
        esc(initial.prompt || "") +
        "</textarea></label>" +
        '<label class="field">关联专题<input id="topics" placeholder="选择下方专题或输入新名称，用顿号分隔" value="' +
        esc(active.join("、")) +
        '"></label>' +
        '<div class="tags">' +
        info.topics.map((s, i) => btn("topic", esc(s), "", "", 'data-index="' + i + '"')).join("") +
        "</div>" +
        check("global", "使用全局热词", initial.global ?? linked.include_global ?? false) +
        "<details " +
        (initial.words || linked.words ? "open" : "") +
        '><summary>本期补充词</summary><textarea aria-label="本期补充词" id="words" maxlength="2000" rows="3" placeholder="每行一个标准词，可用竖线追加误写">' +
        esc(initial.words ?? linked.words ?? "") +
        "</textarea></details></section>" +
        '<section class="panel"><h3>本期处理步骤</h3>' +
        check("single", "单路转写", has && ["single", "both"].includes(preferred), !has) +
        check("multi", "多路转写", has && multi && ["multi", "both"].includes(preferred), !has || !multi) +
        '<p class="muted">' +
        esc(
          has ? info.model + " · 音轨 " + (info.track ?? "默认") + (info.test ? " · 试转写" : "") : "未选择媒体",
        ) +
        "<br>" +
        esc(multi ? "并行来源 · " + info.models.join("、") : "需多路时，请先在启动器配置多重转写并重新打开。") +
        "</p>" +
        (multi
          ? '<p class="muted">多路包含基准原稿，同时勾选只运行一次基准模型。仅本地比对，术语分析可参考分歧。</p>'
          : "") +
        check("ocr", has && !video ? "音频没有画面，无法提取画面热词" : "从视频画面提取热词", video && !!initial.ocr, !video) +
        (video && info.cache ? check("cache", "仅读取已有画面缓存", initial.cache ?? true) : "") +
        '<label class="field">AI 模型<select id="ai">' +
        option("", "不使用 AI", !model) +
        info.providers.map((p) => option(p.id, p.label + " · " + p.model, model === p.id)).join("") +
        "</select></label>" +
        check("analyze", "用 AI 筛选画面词并从字幕归纳术语", !!model && (initial.analyze ?? true), !model) +
        '<p class="muted" id="aiTarget"></p><p class="muted">可单独提取画面词、导入字幕或只整理词表。关闭 AI 时仅使用本地筛选和已有词匹配。</p></section></div>' +
        '<div class="spread bar"><span class="muted grow" id="plan"></span>' +
        btn("start", "核对并开始 " + ic("arrow"), "primary") +
        "</div>",
      btn("manage", ic("book") + "系列与词库", "ghost"),
    );
    $("profile")?.addEventListener("change", (e) => {
      const { ai, analyze, cache, words } = readOptions();
      const profile = e.target.value === "" ? {} : info.profiles[+e.target.value];
      setup({ ...profile, ai, analyze, cache, words });
    });
    $("title").onchange = () => {
      if (!$("topics").value) $("topics").value = $("title").value.trim();
    };
    $("ai").onchange = () => {
      $("analyze").disabled = !$("ai").value;
      $("analyze").checked = !!$("ai").value;
    };
    $("stage").oninput = refreshPlan;
    $("stage").onchange = refreshPlan;
    refreshPlan();
  }
  function refreshPlan() {
    if (phase !== "setup") return;
    const p = info.providers.find((p) => p.id === $("ai").value);
    $("aiTarget").textContent = p ? p.baseUrl : "可先在启动器的 AI 设置中验证模型。";
    const asr = $("multi").checked ? "多路转写" : $("single").checked ? "单路转写" : "";
    if (info.source)
      $("sourceSummary").textContent = asr
        ? "将重新转写，替代本次导入的 " + info.source + "，可能再次计费。"
        : "复用原稿 " + info.source + "，无需重新转写。";
    const sources = [asr || (info.source ? "已有字幕" : ""), $("ocr").checked ? "画面提取" : ""].filter(Boolean);
    const output = asr || info.source ? (p ? "可选全文校对 → 另存工程" : "另存工程") : "仅保存词表";
    $("plan").textContent = (sources.join(" + ") || "手动整理") + " → 确认热词 → " + output;
  }
  function readOptions() {
    return {
      title: $("title").value.trim(),
      prompt: $("prompt").value.trim(),
      topics: words($("topics").value),
      global: $("global").checked,
      words: $("words").value.trim(),
      asr: $("multi").checked ? ($("single").checked ? "both" : "multi") : $("single").checked ? "single" : "none",
      ocr: $("ocr").checked,
      cache: !!$("cache")?.checked,
      ai: $("ai").value,
      analyze: $("analyze").checked,
      revision: info.library.revision,
    };
  }
  function confirmStart() {
    options = readOptions();
    const asr = options.asr !== "none",
      multi = ["multi", "both"].includes(options.asr);
    const provider = info.providers.find((p) => p.id === options.ai);
    let note = [];
    if (asr)
      note.push(
        "使用 " +
          [info.model, ...(multi ? info.models : [])].join("、") +
          " 转写「" +
          info.media +
          "」。云端各路将收到所选音轨和支持的热词，可能分别计费。本次另存 SRT 和工程，不执行启动器的自动后处理。",
      );
    if (asr && info.linked?.words) note.push("启动器中的本期补充已复制到这里。系列任务不清除普通转写的暂存词。");
    if (asr && info.source) note.push("新转写将作为本次校对原稿，忽略当前导入的字幕。");
    if (options.ocr)
      note.push(options.cache ? "只使用已有 OCR 缓存。" : "本机扫描画面（全画面，每秒 1 帧），可与转写并行。");
    if (options.analyze && provider && (asr || info.source || options.ocr))
      note.push(
        "将发送字幕、分歧文本、画面识别文字和背景提示给 " +
          provider.model +
          "（" +
          provider.baseUrl +
          "），不发送截图，可能计费。",
      );
    note.push("本期词、命中原句和判断以明文留在本机。重新开始会替换本期草稿，保留上次定稿。");
    open(
      "确认本期任务",
      '<div class="stack">' +
        note.map((n) => "<p>" + esc(n) + "</p>").join("") +
        "</div>" +
        '<div class="row foot">' +
        btn("close", "返回") +
        btn("launch", "开始", "primary") +
        "</div>",
      "start",
    );
  }
  function startReview(rows) {
    terms = rows;
    changed = false;
    serial = rows.reduce((maximum, row) => Math.max(maximum, row.id), 0);
    stack = [];
    q = "";
    opened = ["ask"];
    browse = false;
    stage("review", "02 确认热词 · " + (options.title || info.source || info.media), "");
    select(pending()[0]?.id ?? null);
  }
  function offerAnalysisRetry(stopped) {
    open(
      stopped ? "字幕术语分析已中断" : "部分字幕术语尚未分析",
      "<p>可仅重新发送未完成的字幕批次。重试可能产生费用，不会重复转写或扫描画面。</p>" +
        '<div class="row foot">' +
        btn("close", stopped ? "返回准备页" : "继续核对") +
        btn("retryAnalysis", "重试未完成批次", "primary") +
        "</div>",
      "partial",
    );
  }
  async function processing(kind) {
    const selected = new Set(Array.from(document.querySelectorAll("[name=change]:checked"),
      (box) => suggestions[Number(box.value)].id));
    await api(kind, { options });
    modal.close();
    notice();
    stage(
      "running",
      kind === "proof" ? "03 全文校对" : "01 整理素材",
      '<h2>正在处理</h2><div id="progress" aria-live="polite"></div><div class="spread"><span class="muted">可以最小化窗口。请保留启动器，完成后回来核对。</span>' +
        btn("stop", "停止处理") +
        "</div>",
    );
    while (phase === "running") {
      const r = await api("status");
      $("progress").innerHTML = Object.entries(r.steps)
        .map(([k, v]) => '<div class="row spread"><b>' + esc(k) + "</b><span>" + esc(v) + "</span></div>")
        .join("");
      if (r.busy) {
        await new Promise((resolve) => setTimeout(resolve, 550));
        continue;
      }
      notice([...(r.warnings || []), r.failure].filter(Boolean).join(" · "));
      if (r.failure) {
        if (kind === "proof") ready();
        else {
          info = await api("info");
          setup(options);
          if (r.retryAnalysis) offerAnalysisRetry(true);
        }
        return;
      }
      if (kind === "proof") {
        suggestions = r.changes;
        showChanges(r.partial, selected);
        return;
      }
      info.source = r.source;
      startReview(r.terms);
      if (r.partial) offerAnalysisRetry(false);
      return;
    }
  }
  function ready() {
    const p = info.providers.find((p) => p.id === options.ai);
    stage(
      "saved",
      "02 词表已保存",
      "<h2>本期已收录 " +
        included().length +
        " 个词</h2>" +
        "<p>本期记录已保存在本机。" +
        (info.source ? "可以另存带热词关联的工程，或先进行全文校对。" : "当前没有字幕，可单独保存词表。") +
        "词表副本保存到视频或字幕旁。JSON 含原句、补充提示和排除记录。</p>" +
        '<div class="tags">' +
        (included().length ? btn("txt", "保存标准词 TXT") : "") +
        btn("snapshot", "保存本期记录 JSON") +
        btn("back", "返回词表") +
        btn("home", "回到准备页") +
        '</div><p id="result" class="muted"></p>' +
        (info.source
          ? '<section class="panel"><h3>' +
            esc(info.source) +
            '</h3><p class="muted">' +
            esc(
              p
                ? "点击校对会将主轨字幕、本期词表（含命中的长期词、别称与误写）和提示发给 " +
                    p.model +
                    " · " +
                    p.baseUrl +
                    "，可能计费。建议需逐条勾选，不改原文件。"
                : "未选择可用 AI。仍可另存工程。",
            ) +
            '</p><div class="tags">' +
            btn("export", "另存工程和 SRT") +
            (p ? btn("proof", "发送并校对全文", "primary") : "") +
            "</div></section>"
          : ""),
    );
  }
  function showChanges(partial, selected) {
    stage(
      "changes",
      "03 核对字幕",
      '<div class="spread"><h2>' +
        suggestions.length +
        " 处建议</h2>" +
        (partial ? btn("proof", "重试未完成批次（可能计费）") : "") +
        btn("back", "返回词表") +
        "</div>" +
        '<p class="muted">只应用勾选的修改，原工程不变。数字、否定词和专名请对照原声判断。</p><div>' +
        suggestions
          .map(
            (s, i) =>
              '<label class="row entry"><input type="checkbox" name="change" value="' +
              i +
              (selected.has(s.id) ? '" checked>' : '">') + "<time>" +
              clock(s.start) +
              "</time><div><p>" +
              esc(s.text) +
              "</p><p>" +
              esc(s.after) +
              "</p></div></label>",
          )
          .join("") +
        '</div><div class="bar spread"><span id="result" class="muted">已选 0 处</span>' +
        btn("export", "另存工程和 SRT", "primary") +
        "</div>",
    );
    $("stage").onchange = () => {
      $("result").textContent = "已选 " + document.querySelectorAll("[name=change]:checked").length + " 处";
    };
    $("stage").onchange();
  }
  const current = () => terms.find((t) => t.id === id);
  const included = () => terms.filter(accepted);
  const pending = () => terms.filter((x) => x.g === "ask");
  const group = (k) =>
    terms.filter(
      (t) =>
        t.g === k && (!q || [t.n, ...t.a, ...t.b].some((w) => w.toLowerCase().includes(q.trim().toLowerCase()))),
    );
  const save = () => {
    changed = true;
    if (stack.length >= 20) stack.shift();
    stack.push(structuredClone({ terms, id, opened, q, shots, lines, browse }));
  };
  function select(newId, msg = "") {
    id = newId;
    shots = lines = 0;
    message = msg;
    browse = false;
    const g = current()?.g;
    if (g && !opened.includes(g)) opened.push(g);
    draw();
  }
  function next(msg) {
    q = "";
    opened = ["ask"];
    $("groups").scrollTop = 0;
    const wait = pending();
    select(wait[0]?.id ?? null, msg);
  }
  function drawGroups() {
    $("groups").innerHTML =
      Object.entries(config)
        .map(([k, [label, glyph, color]]) => {
          const items = group(k),
            show = q || opened.includes(k);
          if (!items.length && (q || k !== "ask")) return "";
          const count = '<span class="num ' + (k === "ask" ? "brandcount" : "") + '">' + items.length + "</span>";
          return (
            '<div class="group" data-group="' +
            k +
            '">' +
            btn(
              "group",
              ic(glyph, color) + '<span class="grow">' + label + "</span>" + count + ic(show ? "down" : "right"),
              "groupbtn",
              "",
              'data-key="' + k + '" aria-expanded="' + !!show + '" ' + (q ? "disabled" : ""),
            ) +
            (show
              ? items
                  .map((t) =>
                    btn(
                      "pick",
                      '<b class="grow">' + esc(t.n) + "</b><small>" + esc(k === "ask" ? t.why : t.t) + "</small>",
                      "candidate",
                      "",
                      'data-id="' + t.id + '" aria-current="' + (id === t.id) + '"',
                    ),
                  )
                  .join("")
              : "") +
            "</div>"
          );
        })
        .join("") || '<div class="empty">未找到匹配词条' + btn("clear", "清空搜索") + "</div>";
  }
  function relations(t, k, label) {
    return (
      '<span class="muted">' +
      label +
      '</span><div class="tags">' +
      t[k]
        .map((w, i) =>
          btn(
            "chip",
            esc(w) + ic("down"),
            "tag " + (k === "b" ? "typo" : ""),
            "调整「" + w + "」",
            'data-key="' + k + '" data-index="' + i + '"',
          ),
        )
        .join("") +
      btn("plus", ic("plus"), "add", "添加" + label, 'data-key="' + k + '"') +
      "</div>"
    );
  }
  const pager = (k, i, n) =>
    n < 2
      ? ""
      : '<div class="row pager">' +
        icon(k + "Prev", "left", k === "shot" ? "上一张" : "上一句", i === 0 ? "disabled" : "") +
        "<span>" +
        (i + 1) +
        " / " +
        n +
        "</span>" +
        icon(k + "Next", "right", k === "shot" ? "下一张" : "下一句", i === n - 1 ? "disabled" : "") +
        "</div>";
  // Keep original spelling, spacing and repeated headings intact when navigating the text library.
  function wireLibrarySearch() {
    const editor = $("library"), scope = $("libraryScope"), search = $("librarySearch");
    let matches = [], cursor = -1;
    function refresh() {
      const counts = new Map([["", 0]]);
      const rows = [];
      let section = "", offset = 0;
      editor.value.split("\n").forEach((raw, line) => {
        const text = raw.trim(), tag = /^\[([^\[\]]*)\]\s*/.exec(text);
        const word = tag ? text.slice(tag[0].length) : text;
        if (tag && !word) section = tag[1].trim();
        if (word) {
          const topic = tag ? tag[1].trim() : section;
          counts.set(topic, (counts.get(topic) || 0) + 1);
          rows.push({ topic, word, line, start: offset + raw.lastIndexOf(word) });
        }
        offset += raw.length + 1;
      });
      const previous = scope.value;
      scope.innerHTML = option("", "全部 · " + rows.length, true) +
        Array.from(counts, ([name, count]) =>
          option(":" + name, (name ? "专题 · " + name : "全局") + " · " + count, false),
        ).join("");
      if (previous && counts.has(previous.slice(1))) scope.value = previous;
      const query = search.value.trim().toLowerCase();
      matches = rows.filter(({ topic, word }) =>
        (!scope.value || scope.value === ":" + topic) && word.toLowerCase().includes(query),
      );
      cursor = -1;
      $("libraryCount").textContent = "匹配 " + matches.length + " 行";
      $("libraryNext").disabled = !matches.length;
    }
    function nextMatch() {
      if (!matches.length) return;
      cursor = (cursor + 1) % matches.length;
      const row = matches[cursor];
      editor.focus();
      editor.setSelectionRange(row.start, row.start + row.word.length);
      editor.scrollTop = Math.max(0, (row.line - 3) * parseFloat(getComputedStyle(editor).lineHeight));
      $("libraryCount").textContent = cursor + 1 + " / " + matches.length;
    }
    editor.oninput = scope.onchange = search.oninput = refresh;
    $("libraryNext").onclick = nextMatch;
    search.onkeydown = (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        nextMatch();
      }
    };
    refresh();
  }
  function manage() {
    open(
      "系列与词库",
      '<details><summary>最近定稿 · ' + info.history.slice(0, 20).length + ' 期</summary>' +
        '<p class="muted">再次选择同一素材即可继续整理。</p>' +
        '<div class="stack">' +
        (info.history
          .slice(0, 20)
          .map(
            (h) =>
              '<div class="row spread"><b>' +
              esc(h.title || "单期") +
              "</b><span>" +
              esc(h.file) +
              " · " +
              Number(h.count) +
              " 词</span></div>",
          )
          .join("") || "还没有记录") +
        "</div></details>" +
        '<div class="tags" id="libraryTools"><select id="libraryScope" aria-label="定位全局或专题"></select>' +
        '<input type="search" class="grow" id="librarySearch" aria-label="查找词条" placeholder="搜索标准词或误写">' +
        '<span id="libraryCount" role="status" class="muted"></span><button type="button" id="libraryNext">定位下一个</button></div>' +
        '<label class="field">本机长期词库<textarea id="library" rows="12" wrap="off">' +
        esc(info.library.text) +
        "</textarea></label>" +
        '<p class="muted">一行一个标准词，可写「真希 | 真西」。独占一行的 [专题名] 开始新分组，[] 切回全局。删除或改名会影响关联工程。这里直接保存到本机。</p>' +
        '<div class="row foot">' +
        btn("close", "取消") +
        btn("saveLibrary", "保存词库", "primary") +
        "</div>",
      "library",
      true,
    );
    wireLibrarySearch();
  }
  function preview() {
    const items = included(),
      wait = pending();
    open(
      "最终词表 · " + items.length + " 词",
      '<p class="muted">已排除 ' +
        groupCount("no") +
        " 词。" +
        (wait.length ? "还有 " + wait.length + " 项待确认。" : "已处理所有待确认项。") +
        " 点击标准词可回到证据页。</p>" +
        '<div class="row wrap">' +
        btn("allRows", "全选") +
        '<span>将所选设为</span><select class="dest" aria-label="批量归属" id="batchDest">' +
        destOptions() +
        "</select>" +
        btn("assign", "应用") +
        btn("newTopic", "新建专题", "ghost") +
        "</div>" +
        '<div id="previewRows"><table><thead><tr><th></th><th>标准词</th><th>别称 / 疑似误写</th><th>保存到</th></tr></thead><tbody>' +
        items
          .map(
            (t) =>
              '<tr><td><input aria-label="选中 ' +
              esc(t.n) +
              '" type="checkbox" name="term" value="' +
              t.id +
              '"></td><td>' +
              btn("jump", esc(t.n), "ghost", "", 'data-id="' + t.id + '"') +
              "</td><td>" +
              esc(t.a.join("、") || "—") +
              " / " +
              esc(t.b.join("、") || "—") +
              "</td><td>" +
              destination(t) +
              "</td></tr>",
          )
          .join("") +
        "</tbody></table></div>" +
        '<p class="muted">默认仅本期。追加长期词库时，别称另列为正确词，疑似误写用竖线标注。本期记录保留完整关系。</p>' +
        '<div class="row wrap">' +
        btn("text", "查看 TXT") +
        btn("add", ic("plus") + "手动添加", "ghost") +
        (wait.length
          ? btn("resume", "继续核对 " + wait.length + " 项 " + ic("arrow"), "primary right")
          : btn("planSave", "核对保存位置 " + ic("arrow"), "primary right")) +
        "</div>",
      "preview",
      true,
    );
  }
  function highlight(text, t) {
    const forms = [t.n, ...t.a, ...t.b].filter(Boolean).sort((a, b) => b.length - a.length);
    const form = forms.find((x) => text.includes(x));
    if (!form) return esc(text);
    return text
      .split(form)
      .map(esc)
      .join('<mark class="' + (t.b.includes(form) ? "" : "good") + '">' + esc(form) + "</mark>");
  }
  function evidence(t) {
    const f = t.pic[shots],
      r = t.asr[lines];
    const left = f
      ? '<section><div class="spread evhead"><h3 class="row">' +
        ic("img") +
        "画面证据</h3>" +
        pager("shot", shots, t.pic.length) +
        "</div>" +
        btn(
          "zoom",
          '<span id="frameInfo">正在读取画面</span><canvas hidden id="frame"></canvas><span class="expand">' +
            ic("expand") +
            "</span>",
          "shot",
          "放大画面",
        ) +
        '<p class="row caption"><time>' +
        clock(f.tMs) +
        "</time>" +
        esc(f.sourceText) +
        "</p></section>"
      : "";
    const texts = r?.choices ? Object.entries(r.choices) : [["", r?.text]];
    const right = r
      ? '<section><div class="spread evhead"><h3 class="row">' +
        ic("wave") +
        (r.choices ? "多路分歧" : "字幕原句") +
        "</h3>" +
        pager("line", lines, t.asr.length) +
        '</div><div class="transcripts">' +
        texts
          .map(
            ([k, v]) =>
              '<div class="transcript"><small>' +
              esc(k ? "第 " + k + " 路" : "主字幕") +
              "</small><span>" +
              highlight(v, t) +
              "</span></div>",
          )
          .join("") +
        '</div><p class="row caption"><time>' +
        clock(r.start) +
        "</time></p></section>"
      : "";
    if (f) queueMicrotask(() => loadFrame(f, "frame"));
    return '<div class="evidence">' + left + right + "</div>";
  }
  async function loadFrame(f, target) {
    const canvas = $(target),
      hint = $(target + "Info");
    if (!canvas) return;
    try {
      const result = await api("frame", { frame: f });
      const image = new Image();
      image.src = result.image;
      await image.decode();
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const [x, y, x2, y2] = f.box;
      ctx.strokeStyle = "#ff564d";
      ctx.lineWidth = Math.max(2, canvas.width / 400);
      ctx.strokeRect(x, y, x2 - x, y2 - y);
      canvas.hidden = false;
      hint.hidden = true;
    } catch {
      hint.textContent = "缓存图片不可用，请参考画面原文。";
    }
  }
  function enlarged() {
    const t = current(),
      f = t.pic[shots];
    open(
      "画面证据 · " + clock(f.tMs),
      '<div id="largeInfo">正在读取画面</div><canvas hidden id="large"></canvas><div class="spread"><span class="muted">' +
        esc(f.sourceText) +
        "</span>" +
        pager("shot", shots, t.pic.length) +
        "</div>",
      "zoom",
      true,
    );
    loadFrame(f, "large");
  }
  const handler = {
    async choose() {
      const before = readOptions(),
        res = await api("choose");
      if (res.cancelled) return;
      Object.assign(info, res);
      info.linked = res.scope || {};
      setup({
        ...before,
        asr: "none",
        ...(res.scope
          ? { topics: res.scope.topics, global: res.scope.include_global, words: res.scope.words }
          : { topics: [], global: false, words: "" }),
      });
    },
    topic(b) {
      const name = info.topics[b.dataset.index],
        arr = words($("topics").value);
      $("topics").value = (arr.includes(name) ? arr.filter((x) => x !== name) : [...arr, name]).join("、");
    },
    start: confirmStart,
    launch: () => processing("start"),
    retryAnalysis: () => processing("retryAnalysis"),
    stop: () => api("stop"),
    manage,
    async saveLibrary() {
      const before = readOptions();
      await api("library", { text: $("library").value, revision: info.library.revision });
      info = await api("info");
      modal.close();
      setup(before);
      notice("词库已更新。使用小墨时请重新核对发送许可。");
    },
    async home() {
      await flushDraft();
      info = await api("info");
      notice();
      setup(options);
    },
    back() {
      startReview(terms);
    },
    async resume() {
      if (phase === "review") {
        modal.close();
        next("");
        return;
      }
      await restore(false);
    },
    restore: () => restore(true),
    theme() {
      const d = document.documentElement.dataset;
      d.theme = d.theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("maw-series-theme", d.theme);
      } catch {}
      document.querySelector("[data-act=theme]").innerHTML = ic(d.theme === "dark" ? "sun" : "moon");
    },
    allRows() {
      const all = Array.from(document.getElementsByName("term"));
      const checked = !all.every((n) => n.checked);
      all.forEach((n) => (n.checked = checked));
    },
    assign() {
      const selected = Array.from(document.querySelectorAll("[name=term]:checked")).map((n) => +n.value);
      if (!selected.length) return fail("请先勾选要更改归属的词条。");
      save();
      terms.filter((t) => selected.includes(t.id)).forEach((t) => (t.dest = $("batchDest").value));
      schedule();
      draw();
      preview();
    },
    newTopic() {
      open(
        "添加关联专题",
        '<input id="newTopic" aria-label="专题名称" maxlength="80"><div class="row foot">' +
          btn("preview", "取消") +
          btn("createTopic", "添加", "primary") +
          "</div>",
        "topic",
      );
    },
    createTopic() {
      const value = $("newTopic").value.trim();
      if (!value || /[|\[\]、，,]/.test(value)) return fail("请输入单个专题名。");
      options.topics = uniq([...options.topics, value]);
      schedule();
      draw();
      preview();
    },
    async planSave() {
      await flushDraft();
      const r = await api("save", {
        preview: true,
        terms,
        topics: options.topics,
        revision: info.library.revision,
      });
      open(
        "确认归档",
        "<p>记录本期 " +
          included().length +
          " 个词，保留原始判断和证据引用。系列下次可沿用本次步骤、专题与提示。</p>" +
          '<div class="panel"><b>追加到长期词库</b>' +
          (Object.entries(r.additions)
            .map(([topic, rows]) => "<p>" + esc(topic || "全局") + " · " + esc(rows.join("、")) + "</p>")
            .join("") || "本期无新增长期词") +
          "</div>" +
          '<p class="muted">工程内本期补充 · ' +
          esc(r.words || "无") +
          '</p><div class="row foot">' +
          btn("preview", "返回调整") +
          btn("commit", "确认保存", "primary") +
          "</div>",
        "commit",
        true,
      );
    },
    async commit() {
      const r = await api("save", { terms, topics: options.topics, revision: info.library.revision });
      info.library = r.library;
      modal.close();
      notice();
      suggestions = [];
      ready();
    },
    async txt() {
      const r = await api("txt");
      $("result").textContent = "已保存 " + r.name;
    },
    async snapshot() {
      const r = await api("snapshot");
      $("result").textContent = "已保存 " + r.name + "（含本期原句和提示）";
    },
    proof: () => processing("proof"),
    async export() {
      const ids =
        phase === "changes"
          ? Array.from(document.querySelectorAll("[name=change]:checked")).map((n) => suggestions[n.value].id)
          : [];
      const result = await api("export", { ids });
      stage(
        "done",
        "03 完成",
        "<h2>已另存工程和 SRT</h2><p>应用 " +
          ids.length +
          ' 处修改。原稿保留。</p><div class="panel"><p>' +
          esc(result.project) +
          "</p><p>" +
          esc(result.srt) +
          '</p></div><div class="row">' +
          btn("home", "回到准备页") +
          btn("back", "查看本期词表") +
          "</div>",
      );
    },
  };
  async function restore(final) {
    const r = await api("resume", { final, ai: $("ai").value });
    info.library = r.library;
    notice(r.changed ? "词库已有变化，" + r.changed + " 个原先收录的词需要重新确认。" : "");
    options = r.options;
    options.ai = $("ai").value;
    startReview(r.terms);
  }
  document.addEventListener("change", (e) => {
    if (!e.target.matches("[data-dest]")) return;
    const term = terms.find((t) => t.id === +e.target.dataset.dest);
    save();
    term.dest = e.target.value;
    schedule();
    draw();
  });
  async function boot() {
    try {
      info = await api("info");
      setup();
    } catch (e) {
      $("stage").textContent = "无法打开系列精校，请从启动器重试。";
      error(e);
    }
  }
  function detail() {
    const t = current();
    if (!t) {
      $("detail").innerHTML =
        '<div class="empty">' +
        ic("circle") +
        '<h2>待确认项已处理完</h2><p class="muted">本期词表共 ' +
        included().length +
        " 个词，可以继续检查自动收录和排除的词。</p>" +
        btn("preview", "查看最终词表 " + ic("arrow"), "primary") +
        "</div>";
      return;
    }
    $("detail").innerHTML =
      '<div class="spread termhead"><div class="row wrap"><h2>' +
      esc(t.n) +
      '</h2><span class="badge">' +
      esc(t.t) +
      "</span>" +
      icon("edit", "edit", "编辑词条") +
      "</div>" +
      btn("merge", ic("merge") + "<span>合并到…</span>", "ghost", "合并到其他词条") +
      "</div>" +
      '<div class="relations">' +
      relations(t, "a", "常用别称") +
      relations(t, "b", "疑似误写") +
      '<span class="muted">保存到</span>' +
      destination(t) +
      "</div>" +
      (t.note
        ? '<div class="reason">' +
          ic("spark", "purple") +
          "<div><b>" +
          (t.manual ? "核对提示" : "判断依据") +
          "</b>" +
          esc(t.note) +
          "</div></div>"
        : "") +
      evidence(t);
  }
  function draw() {
    if (changed) schedule();
    $("tools").innerHTML =
      '<span class="muted" id="draftStatus"></span>' +
      btn("home", "准备页", "ghost") +
      icon("theme", document.documentElement.dataset.theme === "dark" ? "sun" : "moon", "切换深浅主题") +
      btn("preview", ic("book", "bookicon") + '最终词表 <span class="num">' + included().length + "</span>");
    $("layout").classList.toggle("browse", browse);
    $("mobilebar").innerHTML =
      btn(
        "browse",
        ic(browse ? "left" : "list") +
          (browse ? "返回词条" : "词条列表") +
          ' <span class="num brandcount">' +
          pending().length +
          " 待确认</span>",
        "ghost",
      ) + btn("add", ic("plus") + "添加词条", "ghost");
    $("search").value = q;
    drawGroups();
    detail();
    const t = current();
    $("actions").innerHTML =
      btn("undo", ic("undo") + "<span>撤销</span>", "ghost undo", "撤销上一步", stack.length ? "" : "disabled") +
      '<span class="grow" id="live" role="status">' +
      esc(message || "还剩 " + pending().length + " 项待确认") +
      "</span>" +
      (t
        ? (t.g !== "no" ? btn("reject", "排除", "ghost danger") : "") +
          (t.g === "ask" ? btn("later", "稍后处理", "", "", pending().length < 2 ? "disabled" : "") : "") +
          (t.g === "yes"
            ? btn("review", "重新待定")
            : btn("accept", ic("check") + (t.g === "no" ? "恢复收录" : "确认收录") + "<kbd>↵</kbd>", "primary"))
        : btn("preview", "预览并继续 " + ic("arrow"), "primary"));
  }
  const modal = $("modal");
  let intent, chipKey, chipIndex;
  modal.addEventListener("close", () => {
    if (document.activeElement === document.body)
      document.querySelector('[data-act="accept"],#actions [data-act="preview"]')?.focus({ preventScroll: true });
  });
  function open(title, body, kind = "", wide = false) {
    intent = kind;
    modal.className = wide ? "wide" : "";
    modal.innerHTML =
      '<div class="inside"><div class="spread"><h2 id="dialogTitle">' +
      esc(title) +
      "</h2>" +
      icon("close", "close", "关闭") +
      "</div>" +
      body +
      '<div role="alert" id="errors"></div></div>';
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
    (modal.querySelector("input,select,textarea") || modal.querySelector("button")).focus();
  }
  function foot(label) {
    return '<div class="row foot">' + btn("close", "取消") + btn("submit", label, "primary") + "</div>";
  }
  function edit(t) {
    open(
      t ? "编辑词条" : "手动添加词条",
      '<label class="field">标准写法<input id="name" maxlength="60" value="' +
        esc(t?.n || "") +
        '"></label><label class="field">类型<select id="type">' +
        types.map((x) => "<option " + (x === t?.t ? "selected" : "") + ">" + x + "</option>").join("") +
        "</select></label>" +
        '<label class="field">常用别称<input id="alias" placeholder="多个写法用顿号隔开" value="' +
        esc(t?.a.join("、") || "") +
        '"></label>' +
        '<label class="field">疑似误写<input id="typos" placeholder="供校对参考，不会全局替换" value="' +
        esc(t?.b.join("、") || "") +
        '"></label>' +
        foot(t ? "保存修改" : "添加并收录"),
      t ? "edit" : "add",
    );
  }
  function chip(k, i) {
    chipKey = k;
    chipIndex = i;
    const w = current()[k][i];
    open(
      w,
      '<p class="muted">当前是「' +
        esc(current().n) +
        "」的" +
        (k === "a" ? "别称" : "疑似误写") +
        '。</p><div class="stack">' +
        btn("move", ic("arrow") + "改为" + (k === "a" ? "疑似误写" : "常用别称"), "option") +
        btn("split", ic("split") + "拆为独立词条，加入待确认", "option") +
        btn("remove", ic("close") + "移除关联", "option danger") +
        "</div>",
      "chip",
    );
  }
  function merge() {
    const t = current(),
      choices = terms
        .filter((x) => x.id !== id && x.g !== "no")
        .sort(
          (a, b) =>
            Number(b.t === t.t) - Number(a.t === t.t) ||
            (b.n.slice(0, 2) === t.n.slice(0, 2)) - (a.n.slice(0, 2) === t.n.slice(0, 2)),
        );
    open(
      "合并「" + t.n + "」",
      '<label class="field">保留哪个标准词？<select id="target">' +
        choices.map((x) => '<option value="' + x.id + '">' + esc(x.n) + " · " + x.t + "</option>").join("") +
        "</select></label>" +
        '<p class="muted">「' +
        esc(t.n) +
        "」将作为别称保留，原来的别称、误写和证据一同移入。合并后可再确认一次。</p>" +
        foot("合并并查看"),
      "merge",
    );
  }
  const groupCount = (g) => terms.filter((t) => t.g === g).length;
  const uniq = (list) => [...new Set(list)];
  const words = (s) =>
    uniq(
      s
        .split(/[、,，\n]/)
        .map((x) => x.trim())
        .filter(Boolean),
    );
  function fail(s) {
    $("errors").textContent = s;
  }
  function submit() {
    const t = current();

    if (intent === "merge") {
      const dest = terms.find((x) => x.id === +$("target").value);
      if (!dest) return fail("请选择词条。");
      save();
      dest.a = uniq([...dest.a, t.n, ...t.a]).filter((x) => x !== dest.n);
      dest.b = uniq([...dest.b, ...t.b]).filter((x) => x !== dest.n && !dest.a.includes(x));
      dest.pic.push(...t.pic);
      dest.asr.push(...t.asr);
      dest.dest = "";
      dest.g = "ask";
      dest.why = "合并复核";
      dest.manual = true;
      dest.note = "已把「" + t.n + "」合并为别称。请核对合并后的写法与原始证据。";
      terms = terms.filter((x) => x !== t);
      modal.close();
      q = "";
      select(dest.id, "已合并");
      return;
    }
    if (intent === "plus") {
      const vals = words($("value").value);
      if (!vals.length || vals.some((x) => [t.n, ...t.a, ...t.b].includes(x)))
        return fail("请填写尚未关联的写法。");
      save();
      if (t.dest === "existing") t.dest = "";
      t[chipKey].push(...vals);
      modal.close();
      select(id, "已添加");
      return;
    }
    if (intent === "edit" || intent === "add") {
      const n = $("name").value.trim(),
        a = words($("alias").value),
        b = words($("typos").value),
        type = $("type").value;
      if (!n) return fail("请填写标准写法。");
      if (terms.some((x) => x.n === n && (intent === "add" || x.id !== id)))
        return fail("已有这个标准词，请直接查看或合并。");
      if ([...a, ...b].includes(n) || a.some((x) => b.includes(x)))
        return fail("标准词、别称和误写之间不能重复。");
      save();
      modal.close();
      q = "";
      if (intent === "edit") {
        Object.assign(t, { n, t: type, a, b, dest: t.dest === "existing" ? "" : t.dest });
        select(t.id, t.g === "ask" ? "已保存，待确认" : "已保存修改");
      } else {
        const added = item(n, type, "yes", a, b, "", "你手动添加了这个词。");
        added.manual = true;
        terms.unshift(added);
        select(added.id, "已收录");
      }
    }
  }
  function changeChip(act) {
    const t = current(),
      k = chipKey,
      w = t[k][chipIndex],
      other = k === "a" ? "b" : "a";
    if (act === "split" && terms.some((x) => x.n === w)) return fail("已有同名标准词，可移除本条关联。");
    save();
    if (t.dest === "existing") t.dest = "";
    t[k].splice(chipIndex, 1);
    modal.close();
    if (act === "move") t[other].push(w);
    if (act === "split") {
      const split = item(
        w,
        t.t,
        "ask",
        [],
        [],
        "拆分复核",
        "从「" + t.n + "」中拆出。原始证据仅供参考，请确认词条类型和写法。",
        t.pic.filter((p) => p.sourceText?.includes(w)),
        t.asr.filter((r) => JSON.stringify(r).includes(w)),
      );
      split.manual = true;
      terms.splice(terms.indexOf(t) + 1, 0, split);
      q = "";
      select(split.id, "已拆分");
      return;
    }
    select(id, act === "move" ? "已调整归属" : "已移除关联");
  }
  function run(act, node) {
    const t = current(),
      key = node?.dataset.key,
      index = Number(node?.dataset.index);
    switch (act) {
      case "close":
        modal.close();
        break;
      case "submit":
        submit();
        break;

      case "browse":
        browse = !browse;
        draw();
        break;
      case "group":
        opened = opened.includes(key) ? opened.filter((x) => x !== key) : [...opened, key];
        drawGroups();
        break;
      case "clear":
        q = "";
        $("search").value = "";
        drawGroups();
        $("search").focus();
        break;
      case "pick":
      case "jump":
        if (modal.open) modal.close();
        if (act === "jump") q = "";
        select(+node.dataset.id);
        break;
      case "add":
        edit(null);
        break;
      case "edit":
        edit(t);
        break;
      case "merge":
        merge();
        break;
      case "plus":
        chipKey = key;
        open(
          key === "a" ? "添加常用别称" : "添加疑似误写",
          '<label class="field">关联到「' +
            esc(t.n) +
            '」<input id="value" placeholder="多个写法用顿号隔开"></label>' +
            foot("添加"),
          "plus",
        );
        break;
      case "chip":
        chip(key, index);
        break;
      case "split":
      case "remove":
      case "move":
        changeChip(act);
        break;
      case "shotPrev":
      case "shotNext":
        shots += act === "shotNext" ? 1 : -1;
        detail();
        if (modal.open) enlarged();
        break;
      case "linePrev":
      case "lineNext":
        lines += act === "lineNext" ? 1 : -1;
        detail();
        break;
      case "zoom":
        enlarged();
        break;
      case "later":
        if (pending().length > 1) {
          save();
          terms = terms.filter((x) => x !== t);
          terms.push(t);
          next("已移到待确认末尾");
        }
        break;
      case "accept":
      case "reject":
      case "review": {
        save();
        t.g = act === "reject" ? "no" : act === "accept" ? "yes" : "ask";
        if (act === "review") {
          t.why = "再次核对";
          select(id);
        } else next(act === "accept" ? "已收录「" + t.n + "」" : "已排除「" + t.n + "」");
        break;
      }
      case "undo":
        if (stack.length) {
          ({ terms, id, opened, q, shots, lines, browse } = stack.pop());
          message = "已撤销";
          changed = true;
          draw();
        }
        break;
      case "preview":
        preview();
        break;
      case "text":
        open(
          "TXT · 标准词",
          '<p class="muted">每行一个标准词，可全选复制。别称与疑似误写保留在确认页。</p><textarea id="txt" rows="12" readonly aria-label="标准词文本">' +
            esc(
              included()
                .map((x) => x.n)
                .join("\n"),
            ) +
            '</textarea><div class="row foot">' +
            btn("preview", "返回词表") +
            btn("all", "全选文本", "primary") +
            "</div>",
          "text",
        );
        break;
      case "all":
        $("txt").select();
        break;
    }
  }
  let outside = false;
  const beyond = (e) => {
    const r = modal.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  modal.addEventListener("pointerdown", (e) => (outside = beyond(e)));
  modal.addEventListener("click", (e) => {
    if (e.target === modal && outside && beyond(e)) modal.close();
    outside = false;
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    const { act, key } = b.dataset;
    if (Object.hasOwn(handler, act)) {
      b.disabled = true;
      Promise.resolve()
        .then(() => handler[act](b))
        .catch(error)
        .finally(() => (b.disabled = false));
      return;
    }
    run(act, b);
    if (!b.isConnected && e.detail === 0) {
      const target = (modal.open ? modal : document).querySelector(
        '[data-act="' + act + '"]' + (key ? '[data-key="' + key + '"]' : "") + ":not(:disabled)",
      );
      (target || document.querySelector('[data-act="accept"]'))?.focus({ preventScroll: true });
    }
  });
  document.addEventListener("keydown", (e) => {
    if (closing || e.isComposing || e.altKey) return;
    if (modal.open) {
      if (e.key === "Enter" && e.target.tagName === "INPUT") {
        e.preventDefault();
        submit();
      }
      if (intent === "zoom" && ["ArrowRight", "ArrowLeft"].includes(e.key)) {
        const a = e.key === "ArrowRight" ? "shotNext" : "shotPrev";
        modal.querySelector('[data-act="' + a + '"]:not(:disabled)')?.click();
      }
      return;
    }
    if (phase !== "review" || e.target.matches("input,textarea,select")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      run("undo");
      return;
    }
    if (e.key === "Enter" && current() && !e.target.matches("button") && !e.repeat) {
      e.preventDefault();
      run("accept");
    }
  });
  $("search").addEventListener("input", (e) => {
    q = e.target.value;
    drawGroups();
    $("groups").scrollTop = 0;
  });
  $("search").insertAdjacentHTML("beforebegin", ic("search"));
  $("addbar").innerHTML = btn("add", ic("plus") + "手动添加词条", "ghost");
  try {
    document.documentElement.dataset.theme =
      localStorage.getItem("maw-series-theme") ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  } catch {}
  if (window.pywebview?.api?.call) boot();
  else window.addEventListener("pywebviewready", boot, { once: true });
})();
