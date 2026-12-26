import { editableRow, editError, firstMarkup, formatSelection, paintHighlights, previewBackground, restoreBreaks, selectedRange } from "./review-format.js";
import { containsQuantity, planTerm, sameReviewQuantities } from "./review-terms.js";
import { createTermPanel } from "./review-term-panel.js";

// The host owns group boundaries and timing. Only edited text and styles cross back.
const characters = rows => rows.flatMap(row => Array.from(row.text));

function risk(group, translation) {
  if (group.kinds?.some(kind => ["number", "unit"].includes(kind))) return true;
  // Unit names normally differ across languages. The host also flags unit risks.
  if (translation) {
    const numbers = rows => characters(rows).join("").match(/\d+/gu)?.join("|");
    return numbers(group.source) !== numbers(group.suggested);
  }
  return group.changed && !sameReviewQuantities(group.source, group.suggested);
}

function bounds(a, b) {
  let start = 0, i = a.length, j = b.length;
  while (start < i && start < j && a[start] === b[start]) start++;
  while (i > start && j > start && a[i - 1] === b[j - 1]) { i--; j--; }
  return [start, i, j];
}

// Same bounded LCS as script-match-review, across cue boundaries rather than by row.
function differences(source, result) {
  const a = characters(source), b = characters(result);
  const [start, i, j] = bounds(a, b);
  const removed = new Uint8Array(a.length).fill(1, start, i);
  const added = new Uint8Array(b.length).fill(1, start, j);
  let n = i - start, m = j - start;
  if (!n || !m || n * m > 65536) return { removed, added };
  const width = m + 1;
  const dp = new Uint16Array((n + 1) * width);
  for (let x = 1; x <= n; x++) {
    for (let y = 1; y <= m; y++) {
      const at = x * width + y;
      dp[at] = a[start + x - 1] === b[start + y - 1]
        ? dp[at - width - 1] + 1 : Math.max(dp[at - width], dp[at - 1]);
    }
  }
  while (n && m) {
    if (a[start + n - 1] === b[start + m - 1]) {
      removed[start + --n] = added[start + --m] = 0;
    } else if (dp[(n - 1) * width + m] >= dp[n * width + m - 1]) n--;
    else m--;
  }
  return { removed, added };
}

function sameLockedCue(group) {
  if (group.source.length !== 1 || group.suggested.length !== 1) return false;
  const a = group.source[0], b = group.suggested[0];
  return a.text === b.text && a.start === b.start && a.end === b.end
    && ["bold", "colors"].every(key => JSON.stringify(a[key] ?? []) === JSON.stringify(b[key] ?? []));
}

// Structural choices are scoped to the current host review. Never synthesize a row.
function alternatives(group, view) {
  if (group.locked || !Array.isArray(group.alternatives) || !(view.operation === "resegment"
    || (view.operation === "combo" && view.comboOptions?.resegment !== false))) return [];
  return group.alternatives.filter(option => {
    if (!option || typeof option.id !== "string" || !option.id.trim()
      || group.alternatives.filter(other => other?.id === option.id).length !== 1
      || !["split", "join", "shift"].includes(option.type) || typeof option.reason !== "string"
      || !Array.isArray(option.rows) || !option.rows.length) return false;
    let previous = group.start;
    for (const row of option.rows) {
      if (!row || typeof row.text !== "string" || !row.text.trim() || !Number.isInteger(row.start)
        || !Number.isInteger(row.end) || !(previous <= row.start && row.start < row.end && row.end <= group.end)) return false;
      previous = row.end;
    }
    return true;
  });
}

function canCut(group) {
  return group.changed === true && group.locked === false && Array.isArray(group.kinds) && group.kinds.includes("cut")
    && group.source.length === 1 && (group.suggested.length === 0 ||
      (group.suggested.length === 1 && Boolean(group.suggested[0].text.trim())));
}

function cutLabel(group) {
  if (!group.suggested.length) return "cut_whole";
  return group.kinds.includes("filler") ? "cut_filler" : "cut_part";
}

export function reviewDraft(view) {
  const cleanup = view.operation === "ai_cleanup";
  const maximum = Number.isInteger(view.maxChars) && view.maxChars > 0 ? view.maxChars : 0;
  const translation = view.operation.startsWith("translate_");
  const groups = view.groups.map(group => ({
    ...group, risk: !cleanup && risk(group, translation), alternatives: alternatives(group, view),
    locked: cleanup ? !canCut(group) : group.locked,
    changed: translation && group.locked && sameLockedCue(group) ? false : group.changed,
  }));
  const safe = g => !cleanup && g.changed && !g.locked && !g.risk && g.suggested.length && !g.kinds?.some(kind => ["review", "term"].includes(kind));
  const baseline = g => translation ? (g.risk && !g.locked ? "pending" : "accept") : "keep";
  const choices = groups.map(g => ({ id: g.id, choice: safe(g) ? "accept" : baseline(g) }));
  const termsEnabled = ["combo", "proofread", "custom"].includes(view.operation);
  const initial = choices.slice();
  const undo = [], redo = [];
  function baseRows(i, id) {
    const group = groups[i];
    return id === undefined ? group.suggested : group.alternatives.find(option => option.id === id)?.rows;
  }
  function change(entries) {
    const patch = [];
    for (const [i, choice, rows, requestedId] of entries) {
      const g = groups[i];
      if (!g || g.locked || (choice === "keep" && translation) || !["accept", "edit", "keep", "alternative", "pending"].includes(choice)) continue;
      if (cleanup && !["keep", "accept"].includes(choice)) continue;
      const alternativeId = choice === "edit" && requestedId === undefined ? choices[i].alternativeId : requestedId;
      if (choice === "alternative" && !alternativeId) continue;
      if (alternativeId !== undefined && !["alternative", "edit"].includes(choice)) continue;
      const source = baseRows(i, alternativeId);
      if (!source || (!cleanup && choice !== "keep" && !source.length)) continue;
      const retain = termsEnabled && choice === "keep" && choices[i] === initial[i] && !g.changed;
      if (!retain && choices[i].choice === choice && choices[i].alternativeId === alternativeId && !rows) continue;
      const next = { id: g.id, choice };
      if (alternativeId !== undefined) next.alternativeId = alternativeId;
      if (choice === "edit") next.rows = rows || source.map(row => editableRow(row));
      patch.push({ i, before: choices[i], after: next });
      choices[i] = next;
    }
    if (!patch.length) return;
    undo.push(patch);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }
  function history(back) {
    const patch = (back ? undo : redo).pop();
    if (!patch) return;
    for (const item of patch) choices[item.i] = back ? item.before : item.after;
    (back ? redo : undo).push(patch);
  }
  function resultRows(i) {
    const g = groups[i], decision = choices[i];
    if (decision.choice === "keep") return g.source;
    return decision.rows || baseRows(i, decision.alternativeId) || [];
  }
  function highlightTargets() {
    if (translation || cleanup) return [];
    return groups.flatMap((g, i) => safe(g) && choices[i].choice === "accept"
      && g.suggested.some(row => row.bold?.length) ? [i] : []);
  }
  function canPaint(i) {
    return !cleanup && !translation && !groups[i].locked && ["accept", "alternative"].includes(choices[i].choice)
      && resultRows(i).some(row => row.bold?.length);
  }
  function paint(color, index) {
    const entries = [];
    const targets = index === undefined ? highlightTargets() : canPaint(index) ? [index] : [];
    for (const i of targets) {
      const rows = resultRows(i).map(row => paintHighlights(row, color));
      if (rows.every(Boolean)) entries.push([i, "edit", rows]);
    }
    change(entries);
    return entries.length;
  }
  function format(i, index, start, end, action, color) {
    const current = choices[i];
    if (cleanup || groups[i]?.locked || current?.choice !== "edit" || !current.rows[index]) return false;
    const rows = current.rows.slice();
    const updated = formatSelection(rows[index], start, end, action, color);
    if (!updated) return false;
    if (JSON.stringify(updated) === JSON.stringify(rows[index])) return true;
    rows[index] = updated;
    change([[i, "edit", rows]]);
    return true;
  }
  function problem(i) {
    const { choice, alternativeId } = choices[i];
    if (cleanup) return choice !== "keep" && !(choice === "accept" && canCut(groups[i])) ? { key: "invalid" } : null;
    if (choice === "pending") return { key: "translation_risk" };
    if (choice === "keep") return translation ? { key: "translation_required" } : null;
    if (groups[i].locked && translation) return choice === "accept" && sameLockedCue(groups[i]) ? null : { key: "translation_locked" };
    const result = resultRows(i), original = baseRows(i, alternativeId);
    const missing = translation ? "translation_required" : "invalid";
    if (!result.length || result.length !== original?.length) return { key: missing };
    for (const [index, row] of result.entries()) {
      if (!row.text.trim()) return { key: missing, index };
      if (maximum && Array.from(row.text.replace(/\p{White_Space}/gu, "")).length > maximum) return { key: "too_long", index };
      const error = choice === "edit" && editError(row.text, original[index].text);
      if (error) return { key: error, index };
    }
    return null;
  }
  return {
    groups, translation, cleanup, choices, undo, redo, history, resultRows, format, highlightTargets, paint, canPaint,
    termsEnabled,
    checkpoint(focus) {
      return { focus: groups[focus]?.id ?? groups[0]?.id,
        changes: choices.filter((choice, i) => choice !== initial[i]) };
    },
    restore(state) {
      const indexes = new Map(groups.map((g, i) => [g.id, i]));
      if (!indexes.has(state?.focus) || !Array.isArray(state.changes)) return;
      const entries = [];
      for (const item of state.changes) {
        const i = indexes.get(item.id);
        if (i === undefined || groups[i].locked) return;
        entries.push([i, item.choice, item.rows, item.alternativeId]);
      }
      change(entries);
      return indexes.get(state.focus);
    },
    matches(i, filter) {
      const g = groups[i];
      if (filter === "Changed") return Boolean(g.changed || ["edit", "alternative"].includes(choices[i].choice));
      if (filter === "Risk") return Boolean(g.risk);
      if (filter === "numbers") {
        const numeric = row => containsQuantity(row.text);
        return g.source.some(numeric) || g.suggested.some(numeric)
          || (["edit", "alternative"].includes(choices[i].choice) && resultRows(i).some(numeric));
      }
      if (filter === "breaks") return Boolean(g.alternatives.length || g.kinds?.some(k => k === "break" || k === "pause")
        || (!cleanup && g.source.length !== g.suggested.length));
      return true;
    },
    canUnify(i) {
      const g = groups[i], decision = choices[i];
      if (!termsEnabled || !g || g.locked || g.hidden || g.authorized === false || g.risk
        || g.kinds?.some(kind => ["review", "cut"].includes(kind))
        || g.source.length !== 1 || g.suggested.length !== 1
        || g.source[0].start !== g.suggested[0].start || g.source[0].end !== g.suggested[0].end) return false;
      return decision.choice === "accept" || (!g.changed && decision === initial[i]
        && g.source[0].text === g.suggested[0].text);
    },
    unify(pair, visible, preview) {
      const plan = planTerm(this, pair, visible);
      if (preview && JSON.stringify(plan.entries) !== JSON.stringify(preview.entries)) return 0;
      change(plan.entries);
      return plan.count;
    },
    decisions() {
      return choices.map((decision, i) => {
        if (decision.choice !== "edit") return decision;
        const base = baseRows(i, decision.alternativeId);
        const rows = decision.rows.map((row, index) => row.text !== base[index].text && (row.bold.length || row.colors.length)
          ? { ...row, styleText: row.text } : row);
        return { ...decision, rows };
      });
    },
    maximum, problem, invalidIndex: () => choices.findIndex((_, i) => problem(i)),
    editBase: i => baseRows(i, choices[i].alternativeId),
    selectedCuts: () => cleanup ? groups.filter((g, i) => choices[i].choice === "accept" && canCut(g)) : [],
    select: (i, choice, id) => change([[i, choice, undefined, id]]),
    bulk: accept => change(groups.flatMap((g, i) => {
      if (choices[i].choice === "edit" || (accept && (!safe(g) || choices[i].choice === "alternative"))) return [];
      return [[i, accept ? "accept" : baseline(g)]];
    })),
    edit(i, index, text) {
      if (choices[i]?.choice !== "edit" || !choices[i].rows[index]) return;
      const rows = choices[i].rows.slice();
      rows[index] = editableRow(rows[index], text);
      change([[i, "edit", rows]]);
    },
  };
}

function part(tag, cls, text = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

function time(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function sentences(rows, mask, removed = false) {
  const block = part("span", "review-sentences");
  let offset = 0;
  for (const row of rows) {
    const line = part("span", "review-line");
    let previous, span, run = "";
    for (const [i, char] of Array.from(row.text).entries()) {
      const bold = row.bold?.some(([a, b]) => a <= i && i < b);
      const color = row.colors?.find(([a, b]) => a <= i && i < b)?.[2];
      const marked = mask?.[offset++];
      const key = [bold, color, marked].join("/");
      if (previous !== key) {
        if (span) span.textContent = run;
        run = "";
        span = part(marked ? (removed ? "del" : "mark") : "span", bold ? "review-bold" : "");
        if (/^#[a-f0-9]{6}$/iu.test(color)) {
          span.style.color = color;
          span.style.backgroundColor = previewBackground(color);
        }
        line.append(span);
        previous = key;
      }
      run += char;
    }
    if (span) span.textContent = run;
    block.append(line);
  }
  return block;
}

// Only an explicitly selected local File is used. No file name or URL enters the review.
function reviewPlayback($, label, current) {
  let audio, url, boundary, timer, selection;
  const status = $("AudioStatus");
  function sync() {
    $("Play").disabled = !audio || !current() || boundary !== undefined;
    $("Stop").disabled = boundary === undefined;
  }
  function stop() {
    clearTimeout(timer);
    selection = boundary = undefined;
    audio?.pause();
    sync();
  }
  function release() {
    stop();
    if (audio) {
      audio.onerror = audio.ontimeupdate = audio.onended = audio.onplaying = null;
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    }
    audio = url = selection = undefined;
    $("Media").value = "";
    status.textContent = "";
    sync();
  }
  function fail() {
    release();
    status.textContent = label("audio_error");
  }
  function check() {
    if (!audio || boundary === undefined) return;
    const ms = (boundary - audio.currentTime) * 1000;
    if (ms <= 0) return stop();
    clearTimeout(timer);
    timer = setTimeout(check, Math.min(200, Math.max(10, ms)));
  }
  $("PickMedia").onclick = () => {
    stop();
    selection = current();
    $("Media").click();
  };
  $("Media").onchange = () => {
    const file = $("Media").files?.[0];
    if (!file || !selection || selection !== current()) {
      $("Media").value = "";
      selection = undefined;
      return;
    }
    release();
    audio = new Audio();
    url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onerror = fail;
    audio.ontimeupdate = audio.onplaying = check;
    audio.onended = stop;
    audio.src = url;
    sync();
  };
  $("Play").onclick = async () => {
    const group = current(), player = audio;
    if (!group || !player || boundary !== undefined) return;
    if (!(group.start >= 0 && group.end > group.start) || group.start >= player.duration * 1000) {
      status.textContent = label("audio_error");
      return;
    }
    status.textContent = "";
    boundary = group.end / 1000;
    sync();
    try {
      player.currentTime = group.start / 1000;
      await player.play();
      if (player === audio && current() === group) check();
    } catch (error) {
      if (audio === player && boundary !== undefined && error.name !== "AbortError") fail();
    }
  };
  $("Stop").onclick = stop;
  window.addEventListener("pagehide", release);
  return { stop, release, sync };
}

function preciseTime(ms) {
  return time(ms) + "." + String(ms % 1000).padStart(3, "0");
}

const validReviewId = id => typeof id === "string" && /^[a-zA-Z0-9_-]+$/u.test(id);
const hasView = response => typeof response.view?.operation === "string" && Array.isArray(response.view.groups);

// Only an already loaded snapshot can satisfy a heartbeat. A missing snapshot
// gets one full read, even if the host incorrectly replies "unchanged" again.
export async function reviewSnapshot(bridge, knownReviewId, current = () => true) {
  const known = validReviewId(knownReviewId) ? knownReviewId : undefined;
  let result = await bridge("get_ai_review", known ? { knownReviewId: known } : {});
  if (!current()) return;
  if (known && result?.ok === true && result.pending === true && result.reviewId === known && result.unchanged === true) {
    return result;
  }
  if ((known && result?.ok === false && result.code === "invalid_review")
    || (result?.ok === true && result.pending === true && !hasView(result))) {
    result = await bridge("get_ai_review", {});
    if (!current()) return;
  }
  if (result?.ok !== true || typeof result.pending !== "boolean") throw new Error();
  if (result.pending && (!validReviewId(result.reviewId) || !hasView(result))) throw new Error();
  return result;
}

export function createReviewWorkbench({ bridge, t, ready = () => true }) {
  const $ = id => document.getElementById("review" + id);
  const dialog = document.getElementById("aiReview");
  const label = key => t("review_" + key);
  const filterKeys = ["All", "Changed", "Risk"];
  let draft, reviewId, focus, visible, filter, termPanel, composing = false;
  let submitting = false, polling = false, queued = false, timer, expiredTimer;
  let saveTimer, savedState, savedFocus, savedEdit, writing = false, saving = Promise.resolve();
  const autosave = $("Autosave");
  const draftStatus = key => { $("DraftStatus").textContent = key ? label("draft_" + key) : ""; };
  function saveDraft(action = "save") {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!draft || (action === "save" && !autosave.checked)) return saving;
    const token = reviewId;
    const state = action === "save" ? draft.checkpoint(focus) : undefined;
    const encoded = JSON.stringify(state);
    savedFocus = focus;
    savedEdit = draft.undo.at(-1);
    if (state && encoded === savedState) {
      if (!writing) draftStatus("saved");
      return saving;
    }
    savedState = encoded;
    draftStatus("saving");
    writing = true;
    saving = saving.then(async () => {
      if (token !== reviewId) return;
      const result = await bridge("review_draft", { action, reviewId: token, ...(state && { state }) });
      if (token !== reviewId || savedState !== encoded) return;
      writing = false;
      if (!result?.ok) {
        savedState = undefined;
        draftStatus("failed");
      } else if (!state || (savedFocus === focus && savedEdit === draft.undo.at(-1))) draftStatus(state ? "saved" : "");
    }).catch(() => {
      if (token === reviewId) { writing = false; savedState = undefined; draftStatus("failed"); }
    });
    return saving;
  }
  function scheduleSave() {
    if (!autosave.checked || submitting || !draft) return;
    if (savedState && savedFocus === focus && savedEdit === draft.undo.at(-1) && !saveTimer) return;
    draftStatus("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = undefined; void saveDraft(); }, 350);
  }
  autosave.onchange = () => { void saveDraft(autosave.checked ? "save" : "delete"); };
  const watching = new Map();
  const playback = reviewPlayback($, label, () => draft?.groups[focus]);
  const buttons = new Map();

  function cutSummary(cuts) {
    const whole = cuts.filter(group => !group.suggested.length).length;
    return label("cut_summary").replace("{whole}", whole).replace("{partial}", cuts.length - whole);
  }

  function renderCut(container, group) {
    // Older gaps are already reflected in the projected text. Highlighting the
    // entire difference from the source as a new cut would overstate removal.
    container.append(part("b", "", label("source")), sentences(group.source));
    for (const note of group.notes || []) {
      const style = note.startsWith("已有空隙") ? "review-context" : note.startsWith("本次拟移除") ? "review-removal" : "review-note";
      container.append(part("div", style, note));
    }
    if (group.locked) return;
    container.append(part("b", "", label("cut_result")),
      group.suggested.length ? sentences(group.suggested) : part("span", "review-removal", label("cut_removed")));
  }

  function count() {
    scheduleSave();
    const { choices, undo, redo } = draft;
    const pending = choices.filter(d => d.choice === "pending").length;
    const used = choices.filter(d => d.choice === "accept").length;
    const adjusted = choices.filter(d => d.choice === "alternative").length;
    const edited = choices.filter(d => d.choice === "edit").length;
    $("Count").textContent = label("count").replace("{total}", choices.length)
      .replace("{used}", used).replace("{edited}", edited).replace("{kept}", choices.length - used - edited - pending - adjusted);
    if (adjusted) $("Count").textContent += " · " + label("adjusted") + " " + adjusted;
    if (pending) $("Count").textContent += " · " + label("review") + " " + pending;
    $("Undo").disabled = !undo.length;
    $("Redo").disabled = !redo.length;
    $("Apply").disabled = !choices.length;
    $("Markers").hidden = draft.translation;
    $("Markers").disabled = !choices.length;
    $("Bulk").hidden = draft.translation || draft.cleanup;
    $("Risk").hidden = draft.cleanup;
    if (draft.cleanup) {
      $("Count").textContent = cutSummary(draft.selectedCuts());
      $("Reset").textContent = label("cut_reset");
      return;
    }
    $("Reset").textContent = label(draft.translation ? "restore" : "reset");
  }

  function passage(i) {
    const g = draft.groups[i], decision = draft.choices[i];
    const original = decision.choice === "keep";
    const rows = draft.resultRows(i);
    const button = part("button", "review-passage");
    button.type = "button";
    button.dataset.group = g.id;
    button.tabIndex = i === focus ? 0 : -1;
    button.setAttribute("aria-current", String(i === focus));
    const state = g.locked ? "locked" : decision.choice === "pending" ? "review" : original ? "kept"
      : decision.choice === "edit" ? "edited" : decision.choice === "alternative" ? "adjusted" : "accepted";
    const mask = original || draft.translation ? null : differences(g.source, rows).added;
    const proposedCut = draft.cleanup && !g.locked;
    const stateText = proposedCut ? [label(original ? "kept" : "cut_chosen"), label(cutLabel(g))].join(" · ")
      : g.changed || g.locked || ["edited", "adjusted"].includes(state) ? label(state) : "";
    if (stateText) button.dataset.state = state;
    const caption = [preciseTime(g.start), g.speaker, stateText, g.risk && label("risk")].filter(Boolean).join(" · ");
    button.title = caption;
    button.setAttribute("aria-label", caption + " " + rows.map(row => row.text).join(" "));
    if (proposedCut && !original && !rows.length) button.append(sentences(g.source, new Uint8Array(characters(g.source).length).fill(1), true));
    else button.append(sentences(rows, mask));
    if (proposedCut) {
      button.dataset.cut = original ? "off" : "on";
      button.append(part("span", "review-badge", stateText));
    } else if (draft.cleanup && g.kinds?.includes("review")) button.append(part("span", "review-warning", label("review")));
    if (g.risk) button.append(part("span", "review-warning", label("risk")));
    if (!draft.cleanup && ["edited", "adjusted", "locked"].includes(state)) button.append(part("span", "review-badge", label(state)));
    button.onclick = () => select(i, false);
    buttons.set(i, button);
    return button;
  }

  function manuscript() {
    const list = $("Manuscript");
    buttons.clear();
    const content = document.createDocumentFragment();
    let paragraph, first, previous;
    for (const i of visible) {
      const g = draft.groups[i];
      if (!paragraph || g.speaker !== first.speaker || g.start - first.start >= 20000
        || g.start - previous.end >= 1800) {
        const section = part("div", "review-paragraph");
        const meta = part("span", "review-meta", time(g.start));
        if (g.speaker) meta.append(part("span", "", g.speaker));
        paragraph = part("div", "review-flow");
        section.append(meta, paragraph);
        content.append(section);
        first = g;
      }
      paragraph.append(passage(i));
      previous = g;
    }
    list.replaceChildren(content);
    if (!visible.length) list.append(part("p", "review-context", label(draft.groups.length ? "empty" : "missing")));
  }

  const palette = { teal: "#168A69", blue: "#235CD1", berry: "#B82C58", orange: "#B95013", violet: "#7944C6" };
  function tool(text, click) {
    const button = part("button", "ghost small", text);
    button.type = "button";
    button.onclick = click;
    return button;
  }
  function swatches(parent, apply) {
    for (const [name, color] of Object.entries(palette)) {
      const button = tool("", () => apply(color));
      button.classList.add("review-swatch");
      button.dataset.color = color;
      button.title = label(name) + " " + color;
      button.setAttribute("aria-label", button.title);
      button.style.setProperty("--review-color", color);
      parent.append(button);
    }
  }

  function highlightTools(container) {
    const targets = draft.highlightTargets();
    if ((!targets.length && !draft.canPaint(focus)) || draft.groups[focus].locked) return;
    const options = part("details", "review-options-list");
    options.id = "reviewHighlights";
    const panel = part("div", "review-format");
    const paletteRow = part("div", "review-colors");
    let selected;
    const selectColor = color => {
      selected = color;
      for (const button of paletteRow.children) button.setAttribute("aria-pressed", String(button.dataset.color === color));
    };
    swatches(paletteRow, selectColor);
    selectColor(palette.teal);
    function paint(index) {
      const amount = draft.paint(selected, index);
      render();
      $("Error").textContent = "";
      $("Count").textContent += " · " + label("painted").replace("{count}", amount);
    }
    const actions = part("div", "review-style-actions");
    if (draft.canPaint(focus)) {
      const one = tool(label("paint_group"), () => paint(focus));
      one.id = "reviewPaintBold";
      actions.append(one);
    }
    const all = tool(label("paint_all").replace("{count}", targets.length), () => paint());
    all.id = "reviewPaintAll";
    if (targets.length) actions.append(all);
    panel.append(part("span", "review-context", label("paint_scope")), paletteRow, actions);
    options.append(part("summary", "", label("highlights")), panel);
    container.append(options);
  }

  function editRow(container, index) {
    const groupIndex = focus;
    const original = draft.editBase(groupIndex)[index].text;
    const current = () => draft.choices[groupIndex].rows[index];
    const panel = part("div", "review-format");
    const input = part("textarea", "review-input");
    input.rows = Math.min(6, Math.max(2, current().text.split(/\r\n?|\n/u).length));
    input.value = current().text;
    input.autocomplete = "off";
    input.setAttribute("aria-label", label("edit") + " " + (index + 1));
    const preview = part("div", "review-edit-preview");
    const actions = part("div", "review-style-actions");
    const colors = part("div", "review-colors");
    const hint = part("span", "review-context", label("select_text"));
    const bold = tool(label("weight"), () => apply("bold"));
    const clearColor = tool(label("uncolor"), () => apply("uncolor"));
    const clear = tool(label("clear_style"), () => apply("clear"));
    bold.dataset.format = "bold";
    clearColor.dataset.format = "uncolor";
    clear.dataset.format = "clear";
    swatches(colors, color => apply("color", color));
    actions.append(bold, clearColor, clear);
    panel.append(input, actions, colors, hint, preview);
    container.append(panel);

    function refreshSelection() {
      if (!panel.isConnected) return;
      const row = current();
      const range = selectedRange(row.text, input.selectionStart, input.selectionEnd);
      const covers = ([a, b]) => range && a <= range[0] && b >= range[1];
      const paint = row.colors.find(covers)?.[2];
      const active = Boolean(range && !composing);
      for (const button of panel.querySelectorAll("button")) button.disabled = !active;
      bold.setAttribute("aria-pressed", String(row.bold.some(covers)));
      for (const button of colors.children) button.setAttribute("aria-pressed", String(button.dataset.color === paint));
      hint.textContent = active ? label("selection") + " · " + (range[1] - range[0]) : label("select_text");
    }
    function update() {
      buttons.get(groupIndex).replaceWith(passage(groupIndex));
      preview.replaceChildren(sentences([current()]));
      $("Error").textContent = "";
      count();
      termPanel?.update(false);
      refreshSelection();
    }
    function apply(action, color) {
      if (composing || !panel.isConnected) return;
      const { selectionStart: start, selectionEnd: end } = input;
      if (!draft.format(groupIndex, index, start, end, action, color)) {
        hint.textContent = label("select_text");
        return;
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
      update();
    }
    input.oninput = () => {
      if (!panel.isConnected) return;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      const value = restoreBreaks(input.value, original);
      if (value === current().text) return;
      draft.edit(groupIndex, index, value);
      update();
    };
    input.onkeydown = event => {
      if (!composing && !event.isComposing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        apply("bold");
      }
    };
    for (const name of ["focus", "select", "keyup", "pointerup", "selectionchange"]) input.addEventListener(name, refreshSelection);
    input.addEventListener("compositionend", () => queueMicrotask(refreshSelection));
    preview.append(sentences([current()]));
    refreshSelection();
  }

  function detail() {
    const { groups, choices, translation } = draft;
    const g = groups[focus], choice = choices[focus];
    playback.sync();
    const container = $("Detail");
    container.replaceChildren();
    container.scrollTop = 0;
    $("Previous").disabled = !g || focus === visible[0];
    $("Next").disabled = !g || focus === visible.at(-1);
    $("CutField").hidden = !draft.cleanup || !g || g.locked;
    $("CutSelect").disabled = $("CutField").hidden;
    $("CutSelect").checked = draft.cleanup && choice?.choice === "accept";
    $("CutLabel").textContent = $("CutField").hidden ? "" : label(cutLabel(g));
    $("Accept").hidden = $("Edit").hidden = draft.cleanup;
    $("Keep").textContent = label(draft.cleanup ? "cut_keep" : "keep");
    $("Keep").hidden = translation;
    $("Keep").disabled = !g || g.locked;
    $("Edit").disabled = draft.cleanup || !g || g.locked || !draft.editBase(focus)?.length;
    $("Accept").disabled = !g || g.locked || (!draft.cleanup && !g.suggested.length);
    for (const action of ["Keep", "Accept", "Edit"]) {
      $(action).setAttribute("aria-pressed", String(choice?.choice === action.toLowerCase()));
    }
    if (!g) return;
    const tags = (g.kinds || []).filter(k => ["break", "style", "term", "filler", "pause", "review"].includes(k)).map(label);
    if (g.risk) tags.unshift(label("risk"));
    if (g.locked) tags.unshift(label("locked"));
    if (draft.maximum && !g.locked) tags.push(label("limit").replace("{max}", draft.maximum));
    const caption = [preciseTime(g.start) + " – " + preciseTime(g.end), g.speaker, ...tags].filter(Boolean).join(" · ");
    container.append(part("strong", g.risk ? "review-warning" : "", caption));
    function context(i, key) {
      const other = groups[i];
      if (!other) return;
      const rows = draft.resultRows(i);
      const text = draft.cleanup && !rows.length ? label("cut_removed") : rows.map(row => row.text).join(" ");
      container.append(part("div", "review-context", label(key) + " · " + text));
    }
    context(focus - 1, "before");
    if (draft.cleanup) {
      renderCut(container, g);
      context(focus + 1, "after");
      return;
    }
    const { removed, added } = translation ? {} : differences(g.source, g.suggested);
    container.append(part("b", "", label("source")), sentences(g.source, removed, true),
      part("b", "", label("suggested")), sentences(g.suggested, added));
    for (const note of g.notes || []) container.append(part("div", "review-note", note));
    if (g.alternatives.length) {
      const options = part("details", "review-options-list");
      options.id = "reviewAlternatives";
      options.open = Boolean(choice.alternativeId);
      options.append(part("summary", "", label("alternatives") + " · " + g.alternatives.length));
      for (const option of g.alternatives) {
        const button = part("button", "review-option");
        button.type = "button";
        button.dataset.alternative = option.id;
        button.setAttribute("aria-pressed", String(choice.alternativeId === option.id));
        const times = option.rows.map(row => preciseTime(row.start) + "–" + preciseTime(row.end));
        button.append(part("span", "", [label(option.type), option.reason].filter(Boolean).join(" · ")),
          part("small", "review-context", times.join(" / ")),
          sentences(option.rows, differences(g.source, option.rows).added));
        button.onclick = () => {
          if (choice.alternativeId !== option.id) choose("alternative", option.id);
        };
        options.append(button);
      }
      container.append(options);
    }
    termPanel?.mount(container);
    if (choice.choice === "edit") {
      container.append(part("b", "", label("edit")), part("span", "review-context", label("format")));
      choice.rows.forEach((_, index) => editRow(container, index));
    } else {
      highlightTools(container);
    }
    context(focus + 1, "after");
  }

  function matchesQuery(i, query) {
    const g = draft.groups[i];
    return !query || [g.source, g.suggested, draft.resultRows(i)].some(rows =>
      rows.map(row => row.text).join("").toLocaleLowerCase().includes(query));
  }
  function focusPassage() {
    (buttons.get(focus) || $("All")).focus({ preventScroll: true });
  }
  function select(i, moveFocus = true) {
    if (i === undefined) return;
    if (i !== focus) {
      playback.stop();
      // Keep the textarea alive while typing, then drop stale matches on navigation.
      if (focus !== undefined && (!draft.matches(focus, filter)
        || !matchesQuery(focus, $("Search").value.trim().toLocaleLowerCase()))) {
        focus = i;
        render();
        focusPassage();
        return;
      }
    }
    const old = buttons.get(focus);
    if (old) { old.setAttribute("aria-current", "false"); old.tabIndex = -1; }
    focus = i;
    scheduleSave();
    const next = buttons.get(i);
    next.setAttribute("aria-current", "true");
    next.tabIndex = 0;
    if (moveFocus) next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
    detail();
  }

  function render() {
    $("Error").textContent = "";
    const { groups } = draft;
    const speaker = $("Speaker").value;
    const query = $("Search").value.trim().toLocaleLowerCase();
    const changed = (_, i) => draft.matches(i, "Changed");
    visible = groups.flatMap((g, i) => {
      if (speaker && speaker !== g.speaker) return [];
      if (!draft.matches(i, filter)) return [];
      if (!matchesQuery(i, query)) return [];
      return [i];
    });
    if (!visible.includes(focus)) {
      playback.stop();
      focus = visible.find(i => i > focus) ?? visible[0];
    }
    for (const key of filterKeys) $(key).setAttribute("aria-pressed", String(filter === key));
    $("Inspect").value = filterKeys.includes(filter) ? "" : filter;
    $("Changed").textContent = label("changed") + " · " + groups.filter(changed).length;
    manuscript();
    buttons.get(focus)?.scrollIntoView({ block: "nearest" });
    count();
    detail();
  }

  function translate() {
    if (!draft) return;
    const key = { ai_cleanup: "auto_step_cleanup", proofread: "auto_step_proofread", resegment: "auto_step_resegment", combo: "toolbox_combo",
      translate_zh: "toolbox_translate_zh", translate_en: "toolbox_translate_en", custom: "toolbox_custom" }[draft.operation];
    $("Title").textContent = label("manual") + " · " + t(key);
    const speakers = new Set(draft.groups.map(g => g.speaker).filter(Boolean));
    const current = $("Speaker").value;
    $("Speaker").replaceChildren(new Option(label("speaker"), ""), ...Array.from(speakers, s => new Option(s, s)));
    if (speakers.has(current)) $("Speaker").value = current;
    $("Speaker").hidden = !speakers.size;
    $("Return").textContent = label("return");
    render();
  }

  function choose(action, id) {
    if (focus === undefined) return;
    const switching = draft.choices[focus].choice === "edit" && action !== "edit";
    draft.select(focus, action, id);
    if (!draft.matches(focus, filter) || !matchesQuery(focus, $("Search").value.trim().toLocaleLowerCase())) {
      render();
      focusPassage();
      return;
    }
    buttons.get(focus).replaceWith(passage(focus));
    $("Changed").textContent = label("changed") + " · " + draft.groups.filter((_, i) => draft.matches(i, "Changed")).length;
    count();
    detail();
    $("Error").textContent = "";
    if (switching) {
      const recover = tool(label("recover"), () => history(true));
      recover.id = "reviewRecoverEdit";
      $("Detail").prepend(recover);
      recover.focus({ preventScroll: true });
    }
    if (action === "edit") $("Detail").querySelector(".review-input")?.focus();
    buttons.get(focus)?.scrollIntoView({ block: "nearest" });
    if (!switching && action === "alternative") $("Detail").querySelector('.review-option[aria-pressed="true"]')?.focus();
  }
  function move(delta) { select(visible[visible.indexOf(focus) + delta]); }
  function history(back) { draft.history(back); render(); }
  $("CutSelect").onchange = () => {
    if (draft?.cleanup) choose($("CutSelect").checked ? "accept" : "keep");
  };
  $("Previous").onclick = () => move(-1);
  $("Next").onclick = () => move(1);
  for (const action of ["Keep", "Accept", "Edit"]) $(action).onclick = () => choose(action.toLowerCase());
  for (const key of filterKeys) $(key).onclick = () => { filter = key; render(); };
  $("Inspect").onchange = () => { filter = $("Inspect").value || "All"; render(); };
  $("Speaker").onchange = render;
  $("Search").oninput = event => { if (!event.isComposing) render(); };
  $("Search").addEventListener("compositionend", render);
  $("ToolsToggle").onclick = () => {
    const expanded = dialog.classList.toggle("review-expanded");
    $("ToolsToggle").setAttribute("aria-expanded", String(expanded));
  };
  $("Undo").onclick = () => history(true);
  $("Redo").onclick = () => history(false);
  $("Bulk").onclick = () => { draft.bulk(true); render(); };
  $("Reset").onclick = () => { draft.bulk(false); render(); };
  dialog.addEventListener("compositionstart", () => { composing = true; });
  dialog.addEventListener("compositionend", () => { composing = false; });
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || composing || submitting) {
      if (event.key === "Escape") event.preventDefault();
      return;
    }
    if (event.target.matches("input,textarea,select")) return;
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      history(key === "z" && !event.shiftKey);
      focusPassage();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    }
  };

  function open() {
    $("Return").hidden = true;
    dialog.showModal();
    if (focus !== undefined) select(focus);
  }
  function close() {
    if (submitting || !draft) return;
    void saveDraft();
    dismissCuts();
    playback.stop();
    termPanel?.collapse();
    dialog.close();
    $("Return").hidden = false;
    $("Return").focus();
  }
  $("Collapse").onclick = close;
  dialog.oncancel = event => {
    event.preventDefault();
    if (!composing) close();
  };
  $("Return").onclick = () => draft ? open() : void poll();

  function clear(expired) {
    clearTimeout(saveTimer);
    savedState = savedFocus = savedEdit = saveTimer = undefined;
    writing = false;
    autosave.checked = false;
    draftStatus("");
    dismissCuts();
    playback.release();
    buttons.clear();
    $("Search").value = "";
    dialog.classList.remove("review-expanded");
    $("ToolsToggle").setAttribute("aria-expanded", "false");
    dialog.close();
    termPanel?.dispose();
    termPanel = draft = reviewId = undefined;
    composing = false;
    for (const id of ["Manuscript", "Detail", "Speaker"]) $(id).replaceChildren();
    $("Return").hidden = !expired;
    if (expired) {
      $("Return").textContent = label("expired");
      clearTimeout(expiredTimer);
      expiredTimer = setTimeout(() => { if (!draft) $("Return").hidden = true; }, 4000);
    }
  }

  // Never let a delayed poll re-open an already submitted review.
  let generation = 0;
  async function poll() {
    clearTimeout(timer);
    if (polling || submitting) { queued = true; return; }
    const request = generation;
    polling = true;
    try {
      if (!ready()) { timer = setTimeout(poll, 400); return; }
      const result = await reviewSnapshot(bridge, draft ? reviewId : undefined, () => generation === request);
      if (generation !== request) return;
      if (!result.pending) {
        if (draft) clear(true);
        else if ($("Return").textContent === label("retry")) $("Return").hidden = true;
        return;
      }
      if (result.reviewId === reviewId && draft) {
        if ($("Error").textContent === label("retry")) $("Error").textContent = "";
        return;
      }
      const next = reviewDraft(result.view);
      const local = await bridge("review_draft", { reviewId: result.reviewId, action: "load" });
      if (generation !== request) return;
      clear(false);
      reviewId = result.reviewId;
      draft = { ...next, operation: result.view.operation };
      $("OutputHint").hidden = watching.get("toolbox") !== "srt" && watching.get("batch") !== "srt";
      for (const action of ["Apply", "Markers"]) {
        if ($("OutputHint").hidden) $(action).removeAttribute("aria-describedby");
        else $(action).setAttribute("aria-describedby", "reviewOutputHint");
      }
      if (draft.termsEnabled) termPanel = createTermPanel({
        draft, bridge, label, part, tool, time: preciseTime, focus: () => focus, visible: () => visible,
        navigate: i => select(i, false), render, undo: () => history(true),
      });
      const restored = local?.state ? draft.restore(local.state) : undefined;
      focus = restored ?? next.groups.findIndex(g => g.changed && !g.locked);
      if (restored !== undefined) {
        autosave.checked = true;
        savedFocus = focus;
        savedEdit = draft.undo.at(-1);
        savedState = JSON.stringify(draft.checkpoint(focus));
        draftStatus("restored");
      } else if (!local?.ok || local.state) draftStatus("failed");
      filter = "All";
      translate();
      open();
    } catch {
      if (generation !== request) return;
      if (draft) $("Error").textContent = label("retry");
      else {
        $("Return").textContent = label("retry");
        $("Return").hidden = false;
      }
    } finally {
      polling = false;
      if (!submitting && (queued || draft || watching.size)) {
        clearTimeout(timer);
        timer = setTimeout(poll, queued ? 0 : draft ? 4000 : 900);
        queued = false;
      }
    }
  }

  const cutDialog = $("CutConfirm");
  let pendingCuts;
  function dismissCuts() {
    pendingCuts = undefined;
    if (cutDialog.open) cutDialog.close();
    $("CutList").replaceChildren();
  }
  function askCuts(cuts) {
    playback.stop();
    pendingCuts = { reviewId, groups: cuts };
    $("CutSummary").textContent = cutSummary(cuts);
    $("CutList").replaceChildren();
    for (const group of cuts) {
      const section = part("section", "review-cut-preview");
      const range = preciseTime(group.start) + " – " + preciseTime(group.end);
      section.append(part("strong", "review-removal", [range, group.speaker, label(cutLabel(group))].filter(Boolean).join(" · ")));
      renderCut(section, group);
      $("CutList").append(section);
    }
    cutDialog.showModal();
    $("CutList").scrollTop = 0;
    $("CutBack").focus();
  }
  $("CutBack").onclick = dismissCuts;
  cutDialog.oncancel = event => { event.preventDefault(); dismissCuts(); };
  cutDialog.onkeydown = event => event.stopPropagation();
  $("ConfirmCuts").onclick = () => {
    if (!cutDialog.open || !pendingCuts) return;
    const confirmation = pendingCuts;
    dismissCuts();
    void submit("apply", confirmation);
  };

  async function submit(action, confirmation) {
    if (!draft || submitting || composing || cutDialog.open) return;
    const answer = { action };
    if (action === "apply") {
      if (!draft.groups.length) return;
      const invalid = draft.invalidIndex();
      if (invalid !== -1) {
        filter = "All";
        $("Speaker").value = "";
        $("Search").value = "";
        playback.stop();
        focus = invalid;
        render();
        select(focus);
        const { key, index } = draft.problem(focus);
        $("Error").textContent = label(key).replace("{max}", draft.maximum);
        const input = $("Detail").querySelectorAll(".review-input")[index];
        if (input) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", "reviewError");
          input.focus({ preventScroll: true });
          const match = key === "markup" && firstMarkup(input.value);
          if (match) {
            input.setSelectionRange(match.index, match.index + match[0].length);
            const line = input.value.slice(0, match.index).split("\n").length - 1;
            const height = parseFloat(getComputedStyle(input).lineHeight) || input.scrollHeight / input.value.split("\n").length;
            input.scrollTop = Math.max(0, line * height - input.clientHeight / 2);
          }
          input.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      const cuts = draft.selectedCuts();
      if (confirmation && (confirmation.reviewId !== reviewId || confirmation.groups.length !== cuts.length
        || cuts.some((group, i) => group !== confirmation.groups[i]))) return;
      if (cuts.length) {
        if (!confirmation) return askCuts(cuts);
        answer.confirmCuts = true;
      }
      answer.decisions = draft.decisions();
    }
    playback.stop();
    submitting = true;
    generation++;
    clearTimeout(timer);
    dialog.inert = true;
    dialog.setAttribute("aria-busy", "true");
    try {
      await saveDraft();
      const result = await bridge("submit_ai_review", { reviewId, answer });
      if (result?.ok === true || (result?.ok === false && result.code === "stale_review")) clear(!result.ok);
      else $("Error").textContent = label(result?.code === "invalid_review_answer" && !draft.cleanup
        ? draft.translation ? "translation_invalid" : "answer_invalid" : "error");
    } catch {
      $("Error").textContent = label("error");
    } finally {
      submitting = false;
      dialog.inert = false;
      dialog.removeAttribute("aria-busy");
      void poll();
    }
  }
  for (const key of ["Cancel", "Markers", "Apply"]) $(key).onclick = () => void submit(key.toLowerCase());
  function watch(name, active, outputMode) {
    if (active) watching.set(name, outputMode);
    else if (!watching.delete(name)) return;
    if (!active && !watching.size && !draft) {
      clearTimeout(timer);
      generation++;
      queued = false;
      $("Return").hidden = true;
      return;
    }
    void poll();
  }
  function resume() {
    if (!document.hidden && (watching.size || draft)) void poll();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("focus", resume);
  return { watch, poll, close, translate };
}
