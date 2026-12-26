// Start before either host waits for its bridge, project, or preferences.
(() => {
  const surface = document.currentScript.dataset.surface;
  const key = `maw.new-features.${surface}.session.v1`;
  const duration = 3000;
  let previous = null;
  try { previous = sessionStorage.getItem(key); } catch { /* storage unavailable */ }
  let record;
  try { record = JSON.parse(previous); } catch { /* legacy terminal marker */ }
  // A same-origin opener clones sessionStorage into a new tab. Detect its
  // live token so the clone gets its own opportunity, while reloads retain it.
  try {
    if (record?.tab && window.opener?.MawFeatureStartup?.tab === record.tab) {
      previous = null;
      record = null;
    }
  } catch { /* cross-origin opener: its storage is not accessible */ }
  const tab = record?.tab || globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  const carry = record?.state === 'carry' && Number.isFinite(record.deadline);
  let open = !previous || carry;
  const deadline = carry ? record.deadline : Date.now() - performance.now() + duration;
  let focused = document.hasFocus();
  let timer;
  const events = ['keydown', 'input', 'pointerdown', 'wheel', 'dragover', 'drop'];
  function store(state) {
    try { sessionStorage.setItem(key, JSON.stringify({ state, deadline, tab })); } catch { /* storage unavailable */ }
  }
  function stop() {
    clearTimeout(timer);
    for (const type of events) window.removeEventListener(type, operation, true);
    window.removeEventListener('blur', blur);
    window.removeEventListener('focus', focus);
    document.removeEventListener('visibilitychange', visibility);
  }
  function finish() {
    if (!open) return;
    open = false;
    store('done');
    stop();
  }
  function operation(event) { if (event.isTrusted) finish(); }
  function blur(event) { if (event.isTrusted && focused) finish(); }
  function focus(event) { if (event.isTrusted) focused = true; }
  function visibility(event) { if (event.isTrusted && document.hidden) finish(); }
  function active() {
    if (open && (Date.now() >= deadline || document.hidden || (focused && !document.hasFocus()))) finish();
    if (document.hasFocus()) focused = true;
    return open;
  }
  window.MawFeatureStartup = {
    active, finish, tab,
    // Only the server's initial project-ready reload may carry an unspent opportunity.
    carryReload() {
      if (!active()) return;
      store('carry');
      open = false;
      stop(); // Navigation blur must not overwrite the carry marker.
    },
  };
  if (open) {
    store('pending');
    for (const type of events) window.addEventListener(type, operation, { capture: true, passive: true });
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    timer = window.setTimeout(finish, Math.max(0, deadline - Date.now()));
    active();
  } else if (previous) store('done');
})();
