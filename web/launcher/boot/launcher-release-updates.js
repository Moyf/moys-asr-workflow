// The check is separate from startup; notes and download links are user-initiated.
window.addEventListener('mawlauncherready', () => {
  const app = launcherRuntime;
  const native = app.backend === 'real';
  const config = app.config;
  const currentVersion = String(config.appVersion || $('appVersion').textContent).replace(/^v/, '');
  const badge = $('launcherUpdateBadge'), dialog = $('launcherUpdateDialog');
  const checkButtons = [$('launcherCheckUpdates'), $('aboutCheckUpdates')];
  const auto = $('launcherAutoUpdateCheck'), beta = $('launcherIncludeBeta'), notes = $('launcherUpdateNotes');
  const day = 24 * 60 * 60 * 1000;
  const startupDelay = 60000;
  const mockKey = 'maw.launcher.update-preferences.v1';
  let preferences = { autoCheckUpdates: config.autoCheckUpdates !== false, includeBetaUpdates: config.includeBetaUpdates === true };
  if (!native) {
    try {
      const saved = JSON.parse(localStorage.getItem(mockKey));
      if (saved) preferences = { autoCheckUpdates: saved.autoCheckUpdates !== false, includeBetaUpdates: saved.includeBetaUpdates === true };
    } catch { /* Keep defaults if private storage is unavailable. */ }
  }
  let release = null, checking = null, loading = null, timer, lastCheck = 0, status = '', notesStatus = '';
  let previousFocus, saving = false;

  // Native WebViews can disallow fetch(file:// -> https). The bridge only accepts the
  // release index, its versioned notes, and the repository's public Release API.
  const transport = native ? { async getJson(url, { signal }) {
    signal?.throwIfAborted?.();
    const result = await app.callBackend('release_update_json', { url });
    signal?.throwIfAborted?.();
    if (result?.ok !== true) {
      const error = new Error('Release information unavailable');
      error.code = result?.code || (url.startsWith('https://api.github.com/') ? 'github_unavailable' : 'pages_unavailable');
      throw error;
    }
    return result;
  } } : {};
  const openLink = url => { if (url) void app.callBackend('open_url', { url }); };
  function render() {
    auto.checked = preferences.autoCheckUpdates;
    beta.checked = preferences.includeBetaUpdates;
    for (const button of checkButtons) button.disabled = Boolean(checking) || saving;
    auto.disabled = beta.disabled = saving;
    badge.hidden = !release;
    badge.textContent = release ? t('release_badge') + ' v' + release.version : '';
    const message = status ? t(status) : '';
    $('launcherUpdateStatus').textContent = message;
    $('aboutUpdateStatus').textContent = status === 'release_pref_failed' ? '' : message;
    if (dialog.open && release) {
      $('launcherUpdateCurrent').textContent = 'v' + currentVersion;
      $('launcherUpdateNew').textContent = 'v' + release.version;
      const date = new Date(release.publishedAt);
      $('launcherUpdateMeta').textContent = [t(release.prerelease ? 'release_beta' : 'release_stable'),
        release.publishedAt && Number.isFinite(+date) ? date.toLocaleDateString(document.documentElement.lang) : '',
        release.unavailableChannel && t('release_unavailable_' + release.unavailableChannel)].filter(Boolean).join(' · ');
      if (notesStatus) notes.textContent = t(notesStatus);
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (native && preferences.autoCheckUpdates) {
      timer = setTimeout(() => void check(), Math.max(startupDelay, lastCheck + day - Date.now()));
    }
  }
  function openDialog(trigger) {
    if (!release || dialog.open) return;
    const candidate = release;
    previousFocus = trigger;
    notes.replaceChildren(); notesStatus = 'release_loading';
    dialog.showModal(); render(); $('launcherUpdateTitle').focus();
    const controller = new AbortController(); loading = controller;
    window.MAWReleaseData.loadNotes(candidate, { signal: controller.signal, ...transport }).then(markdown => {
      if (controller.signal.aborted || release !== candidate || !dialog.open) return;
      notesStatus = markdown?.trim() ? '' : 'release_notes_empty';
      if (!notesStatus) renderLauncherReleaseNotes(notes, markdown, openLink);
      render();
    }).catch(() => {
      if (!controller.signal.aborted && release === candidate && dialog.open) {
        notesStatus = 'release_notes_failed'; render();
      }
    });
  }
  async function check(trigger = null) {
    if (checking || (!trigger && !preferences.autoCheckUpdates)) return;
    clearTimeout(timer);
    const controller = new AbortController(); checking = controller;
    lastCheck = Date.now();
    status = trigger ? 'release_checking' : ''; render();
    try {
      const candidate = await window.MAWReleaseData.check({ ...(config.releaseTarget || {}), currentVersion,
        includeBeta: preferences.includeBetaUpdates, signal: controller.signal, ...transport });
      if (controller.signal.aborted) return;
      // Don't replace an open dialog's candidate if a background refresh happens.
      if (dialog.open) return;
      release = candidate;
      status = trigger && !candidate ? 'release_current_ok' : '';
      if (candidate && trigger && !trigger.closest('.hidden') && !document.querySelector('dialog[open]')) openDialog(trigger);
    } catch (error) {
      if (!controller.signal.aborted && trigger) status = error?.code === 'github_rate_limit'
        ? 'release_github_rate_limit' : error?.code === 'github_unavailable'
          ? 'release_github_failed' : error?.code === 'pages_unavailable' ? 'release_pages_failed' : 'release_failed';
    } finally {
      if (checking === controller) { checking = null; render(); schedule(); }
    }
  }
  async function changePreference() {
    if (saving) return;
    const before = preferences;
    const next = { autoCheckUpdates: auto.checked, includeBetaUpdates: beta.checked };
    const channelChanged = next.includeBetaUpdates !== before.includeBetaUpdates;
    checking?.abort(); checking = null;
    clearTimeout(timer);
    saving = true; preferences = next; status = ''; render();
    try {
      if (native) {
        const saved = await app.callBackend('save_prefs', next);
        if (!saved?.ok) throw new Error('Could not save');
      } else localStorage.setItem(mockKey, JSON.stringify(next));
      Object.assign(config, next);
      if (channelChanged) { release = null; lastCheck = 0; }
    } catch { preferences = before; status = 'release_pref_failed'; }
    finally { saving = false; render(); schedule(); }
  }
  auto.addEventListener('change', changePreference); beta.addEventListener('change', changePreference);
  for (const button of checkButtons) button.addEventListener('click', () => void check(button));
  badge.addEventListener('click', () => openDialog(badge));
  $('launcherUpdateLater').addEventListener('click', () => dialog.close());
  $('launcherUpdateGithub').addEventListener('click', () => openLink(release?.githubUrl));
  $('launcherUpdateDownload').addEventListener('click', () => openLink(release?.downloadUrl || release?.pageUrl));
  // Keep the underlying settings panel open on Escape.
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => {
    loading?.abort(); loading = null; notes.replaceChildren(); notesStatus = '';
    if (previousFocus?.isConnected && !previousFocus.hidden) previousFocus.focus({ preventScroll: true });
  });
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  render(); schedule();
}, { once: true });
