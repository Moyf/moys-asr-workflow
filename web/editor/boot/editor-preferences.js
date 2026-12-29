// WebView uses a fresh localhost origin on restart. Mirror only the personal
// keys supplied by the server; never enumerate browser storage or project data.
let snapshot = null;
let config = null;
let pending = new Map();
let timer = null;
let writing = null;

function changed(key, value) {
  if (!snapshot || !Object.hasOwn(snapshot, key) || value === snapshot[key]) return;
  snapshot[key] = value;
  pending.set(key, value);
  if (!timer) timer = setTimeout(flushEditorPreferences, 120);
}

export function writeEditorPreference(key, value) {
  localStorage.setItem(key, value);
  changed(key, value);
}

export async function flushEditorPreferences() {
  clearTimeout(timer);
  timer = null;
  if (writing) await writing;
  if (!pending.size) return;
  const patch = Object.fromEntries(pending);
  pending.clear();
  writing = (async () => {
    try {
      const body = JSON.stringify({ requestToken: config.requestToken, webviewPreferences: patch });
      const response = await fetch(config.settingsUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
        keepalive: new Blob([body]).size < 60000,
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
    } catch {
      for (const [key, value] of Object.entries(patch)) if (!pending.has(key)) pending.set(key, value);
      document.dispatchEvent(new Event('mawe:preference-error'));
    } finally {
      writing = null;
    }
  })();
  await writing;
}

export function initEditorPreferences(serverConfig) {
  const data = document.getElementById('webview-preferences')?.textContent;
  if (!data || !serverConfig?.settingsUrl || !serverConfig.requestToken) return;
  snapshot = JSON.parse(data);
  if (!snapshot) return;
  config = serverConfig;
  document.addEventListener('mawe:languagechange', () => {
    const saved = localStorage.getItem('mawe.language');
    if (saved) changed('mawe.language', saved);
  });
  window.addEventListener('pagehide', flushEditorPreferences);
  return { getItem: key => localStorage.getItem(key), setItem: writeEditorPreference };
}
