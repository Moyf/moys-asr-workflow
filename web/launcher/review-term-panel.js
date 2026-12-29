import { planTerm, sameReviewQuantities, termCandidate, termIssue } from "./review-terms.js";

export function reviewTermCandidate(draft, i) {
  const g = draft.groups[i];
  if (!g || g.locked || g.hidden || g.authorized === false || g.risk) return null;
  const text = rows => rows.map(row => row.text).join("");
  const decision = draft.choices[i];
  const result = draft.resultRows(i);
  const before = decision.choice === "edit" ? draft.editBase(i) : g.source;
  if (text(result) === text(g.source) || !sameReviewQuantities(before, result)) return null;
  // If an edit cannot be reduced to a spelling pair, never resurrect the
  // superseded suggestion. The user can still type the pair explicitly.
  return termCandidate(text(before), text(result));
}

// Never promote a pair from the management list to the spelling form.
// Legacy hosts may include obsolete pairs in terms but cannot manage them.
export function reviewTermLists(terms, inactiveTerms = []) {
  if (!Array.isArray(terms) || !Array.isArray(inactiveTerms) || terms.length + inactiveTerms.length > 250) return null;
  const seen = new Set(), active = [], inactive = [];
  for (const rows of [terms, inactiveTerms]) {
    for (const item of rows) {
      const { source, target } = item ?? {};
      const issue = termIssue(source, target);
      if (issue === "invalid_term" || source !== source.trim() || target !== target.trim()
          || Object.keys(item).length !== 2 || seen.has(source)) return null;
      seen.add(source);
      if (rows === inactiveTerms) {
        if (issue !== "number_change") return null;
        inactive.push({ source, target });
      } else if (!issue) active.push({ source, target });
    }
  }
  return { active, inactive };
}

export function matchingTerms(draft, terms, visible) {
  const text = visible.filter(i => draft.canUnify(i))
    .map(i => draft.resultRows(i)[0].text).join("\n");
  return terms.filter(pair => text.includes(pair.source))
    .map(pair => ({ pair, count: planTerm(draft, pair, visible).count }))
    .filter(hit => hit.count > 0).sort((a, b) => b.count - a.count);
}

// The preference contains only an opt-in flag; the pairs stay in the native store.
const autoKey = "maw.review.matchLocalTerms";
export function createTermPanel({ draft, bridge, label, part, tool, time, focus, visible, navigate, render, undo }) {
  const name = key => label("term_" + key);
  const root = part("details", "review-options-list");
  root.id = "reviewTerms";
  const body = part("div", "review-terms");
  const status = part("div", "review-context");
  status.id = "reviewTermStatus";
  status.setAttribute("role", "status");
  const locations = part("div", "review-term-locations");
  const summary = part("b", "");
  summary.id = "reviewTermCount";
  const prompt = part("div", "review-term-confirm");
  const buttons = part("div", "review-style-actions");
  const library = part("div", "review-style-actions");
  const stored = part("select", "");
  stored.id = "reviewTermStored";
  stored.setAttribute("aria-label", name("library"));
  stored.hidden = true;
  let terms = [], inactive = [], pending = false, disposed = false, manual = false, shown, applied, origin;
  function control(id, key, act) {
    const button = tool(name(key), act);
    button.id = "reviewTerm" + id;
    return button;
  }
  function field(id, key) {
    const input = part("input", "");
    input.id = "reviewTerm" + id;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = name(key);
    input.setAttribute("aria-label", name(key));
    input.oninput = () => {
      stored.value = "";
      origin = undefined;
      manual = true;
      reset();
    };
    // Text inputs otherwise silently flatten pasted multiline text.
    input.onpaste = event => {
      if (/[\p{C}\u2028\u2029]/u.test(event.clipboardData.getData("text/plain"))) {
        event.preventDefault();
        input.value = "";
        input.oninput();
        status.textContent = name("invalid_term");
      }
    };
    return input;
  }
  const source = field("Source", "source"), target = field("Target", "target");
  const pair = () => ({ source: source.value.trim(), target: target.value.trim() });
  const find = () => terms.find(term => term.source === pair().source);
  const suggest = control("Suggest", "suggest", () => {
    stored.value = "";
    manual = false;
    update();
  });
  const preview = control("Preview", "preview", showPreview);
  const apply = control("Apply", "apply", () => {
    if (!shown || !root.isConnected || disposed) return;
    const count = draft.unify(pair(), visible(), shown);
    if (!count) return showPreview();
    origin = undefined;
    manual = true;
    applied = draft.undo.at(-1);
    render();
    status.textContent = name("applied").replace("{count}", count);
    recover.hidden = false;
    recover.focus();
  });
  const recover = control("Undo", "undo", () => {
    if (applied && applied === draft.undo.at(-1)) undo();
    applied = undefined;
    recover.hidden = true;
  });
  const refresh = control("Load", "library", () => request("list_review_terms", {}));
  const heading = part("summary", "", name("title"));
  const matches = part("div", "review-term-matches");
  matches.id = "reviewTermMatches";
  const automatic = part("input", "");
  automatic.type = "checkbox";
  automatic.id = "reviewTermAuto";
  try { automatic.checked = localStorage.getItem(autoKey) === "1"; } catch { /* session only */ }
  const preference = part("label", "check-field");
  preference.append(automatic, part("span", "", name("auto")));
  automatic.onchange = () => {
    try { localStorage.setItem(autoKey, automatic.checked ? "1" : "0"); } catch { /* session only */ }
    if (automatic.checked) void request("list_review_terms", {});
  };
  let mounted = false, lastScope, lastChange, lastTerms;
  function scanLibrary() {
    const scope = visible(), change = draft.undo.at(-1);
    if (lastScope === scope && lastChange === change && lastTerms === terms) return;
    lastScope = scope;
    lastChange = change;
    lastTerms = terms;
    matches.replaceChildren();
    const hits = terms.length ? matchingTerms(draft, terms, scope) : [];
    heading.textContent = name("title") + (hits.length ? " · " + name("hits").replace("{count}", hits.length) : "");
    matches.hidden = !hits.length;
    for (const { pair, count } of hits) {
      const button = tool(`${pair.source} → ${pair.target} ×${count}`, () => {
        if (!button.isConnected || disposed) return;
        stored.value = String(terms.indexOf(pair));
        stored.onchange();
      });
      matches.append(button);
    }
  }
  const save = control("Save", "save", () => {
    if (!valid()) return;
    if (inactive.some(item => item.source === pair().source)) {
      status.textContent = name("inactive_hint");
      return;
    }
    const old = find();
    if (old) confirm(old, false);
    else request("save_review_term", pair());
  });
  const remove = control("Delete", "delete", () => {
    const old = find();
    if (old && old.target === pair().target) confirm(old, true);
  });
  const manager = part("div", "review-term-inactive");
  manager.id = "reviewTermInactiveList";
  const picker = part("select", "");
  picker.id = "reviewTermInactiveStored";
  picker.setAttribute("aria-label", name("inactive_choose"));
  const selected = () => manager.hidden || picker.value === "" ? null : inactive[Number(picker.value)];
  const discard = control("InactiveDelete", "inactive_delete", () => {
    const old = selected();
    if (old) confirm(old, true);
  });
  const toggle = control("Inactive", "inactive", () => expand(manager.hidden));
  toggle.setAttribute("aria-controls", manager.id);
  toggle.hidden = true;
  manager.append(part("span", "review-context", name("inactive_hint")), picker, discard);
  picker.onchange = () => {
    prompt.replaceChildren();
    discard.disabled = !selected();
  };
  function expand(open) {
    manager.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    picker.value = "";
    picker.onchange();
  }
  expand(false);
  function valid() {
    const error = termIssue(source.value, target.value);
    status.textContent = error ? name(error) : "";
    return !error;
  }
  function reset() {
    shown = undefined;
    prompt.replaceChildren();
    locations.replaceChildren();
    status.textContent = summary.textContent = "";
    apply.hidden = true;
    recover.hidden = !applied || applied !== draft.undo.at(-1);
    remove.hidden = find()?.target !== pair().target;
  }
  function fill(term, scan = true) {
    source.value = term?.source ?? "";
    target.value = term?.target ?? "";
    reset();
    if (term && scan) showPreview();
  }
  function showPreview() {
    reset();
    if (!valid()) return;
    const plan = planTerm(draft, pair(), visible());
    shown = plan;
    summary.textContent = name("count").replace("{total}", plan.total).replace("{count}", plan.count)
      .replace("{skipped}", plan.total - plan.count);
    for (const { i, count, reason, before, after } of plan.locations) {
      const group = draft.groups[i];
      const button = tool("", () => {
        if (disposed || !button.isConnected) return;
        manual = true;
        navigate(i);
        root.scrollIntoView({ block: "nearest" });
      });
      button.dataset.termGroup = group.id;
      button.classList.add("review-term-hit");
      button.append(part("b", "", [time(group.start), group.speaker, "×" + count, !after && name(reason || "skip")].filter(Boolean).join(" · ")),
        part("span", "", before));
      if (after) button.append(part("span", "review-term-result", "→ " + after));
      locations.append(button);
    }
    apply.textContent = name("apply").replace("{count}", plan.count);
    apply.hidden = !plan.count;
  }
  function confirm(previous, deleting) {
    prompt.replaceChildren();
    const fromInactive = inactive.includes(previous);
    const next = deleting ? null : pair();
    const message = name(deleting ? "confirm_delete" : "confirm_replace")
      .replace("{source}", previous.source).replace("{previous}", previous.target).replace("{target}", next?.target ?? "");
    const yes = control("Confirm", deleting ? "delete" : "replace", () => {
      if (!yes.isConnected || disposed || !root.open) return;
      if (fromInactive && (!deleting || selected() !== previous)) return;
      if (deleting) request("delete_review_term", { source: previous.source, target: previous.target, confirmed: true });
      else request("save_review_term", { ...next, overwrite: true, previous: previous.target });
    });
    const no = control("Dismiss", "cancel", () => {
      prompt.replaceChildren();
      if (fromInactive) discard.focus();
    });
    const actions = part("div", "review-style-actions");
    actions.append(no, yes);
    prompt.append(part("span", "", message), actions);
    no.focus();
  }
  function list(lists) {
    terms = lists.active;
    inactive = lists.inactive;
    function options(select, rows, key) {
      select.replaceChildren(new Option(name(key), ""));
      rows.forEach((term, index) => select.add(new Option(term.source + " → " + term.target, String(index))));
    }
    options(stored, terms, "choose");
    scanLibrary();
    stored.hidden = !terms.length;
    options(picker, inactive, "inactive_choose");
    toggle.textContent = name("inactive").replace("{count}", inactive.length);
    toggle.hidden = !inactive.length;
    expand(false);
    remove.hidden = find()?.target !== pair().target;
  }
  async function request(method, data) {
    if (pending || disposed || !root.isConnected) return;
    pending = true;
    body.inert = true;
    prompt.replaceChildren();
    status.textContent = "";
    try {
      const result = await bridge(method, data);
      if (disposed) return;
      const lists = result?.ok && reviewTermLists(result.terms, result.inactiveTerms);
      if (!lists) {
        const errors = ["invalid_request", "invalid_term", "number_change", "duplicate", "stale", "cycle", "limit", "invalid_store"];
        const code = result?.ok ? "invalid_store" : errors.includes(result?.code) ? result.code : "storage_error";
        if (["stale", "invalid_store", "duplicate"].includes(code)) list(reviewTermLists([]));
        status.textContent = name(code);
        return;
      }
      list(lists);
      status.textContent = name(method === "save_review_term" ? "saved" : method === "delete_review_term" ? "deleted"
        : terms.length ? "loaded" : inactive.length ? "inactive_only" : "empty");
    } catch {
      if (!disposed) status.textContent = name("storage_error");
    } finally {
      pending = false;
      body.inert = false;
    }
  }
  stored.onchange = () => {
    prompt.replaceChildren();
    if (stored.value === "") return;
    origin = undefined;
    manual = true;
    fill(terms[Number(stored.value)]);
  };
  buttons.append(suggest, preview, save);
  library.append(refresh, remove);
  body.append(preference, matches, source, target, buttons, library, stored, toggle, manager, prompt, status,
    part("span", "review-context", name("scope")), summary, apply, recover, locations);
  root.append(heading, body);
  root.ontoggle = () => {
    prompt.replaceChildren();
    if (!root.open || disposed) return expand(false);
    update();
  };
  function update(scan = true) {
    if (!root.open) return;
    if (origin && draft.choices[origin.i] !== origin.choice) manual = false;
    const i = focus();
    const pair = reviewTermCandidate(draft, i);
    suggest.disabled = !pair && draft.choices[i].choice !== "edit";
    if (!manual) {
      origin = pair ? { i, choice: draft.choices[i] } : undefined;
      fill(pair, scan);
      if (!pair && draft.choices[i].choice === "edit") status.textContent = name("enter_pair");
    } else if (scan && !termIssue(source.value, target.value)) showPreview();
    else reset();
  }
  return {
    mount(container) {
      container.append(root);
      scanLibrary();
      if (!mounted && automatic.checked) void request("list_review_terms", {});
      mounted = true;
      update();
    },
    update,
    collapse() { root.open = false; expand(false); },
    dispose() { disposed = true; root.remove(); },
  };
}
