// The check is separate from startup; notes and download links are user-initiated.
window.addEventListener('mawlauncherready', () => {
  const app = window.MAWLauncher;
  const native = app.backend === 'real';
  const config = app.config;
  const currentVersion = String(config.appVersion || $('appVersion').textContent).replace(/^v/, '');
  const badge = $('launcherUpdateBadge'), manual = $('launcherCheckUpdates'), dialog = $('launcherUpdateDialog');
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
  const install = $('launcherInstallUpdate'), installStatus = $('launcherInstallStatus');
  const download = $('launcherUpdateDownload');
  let installer = null, installMessage = '';
  function canInstall() {
    const target = config.releaseTarget;
    return native && config.canInstallUpdate === true
      && target?.platform === 'windows' && target.arch === 'x64' && target.variant === 'lite'
      && !release?.unavailableChannel && release?.prerelease === false && /^1\.\d+\.\d+$/.test(release.version);
  }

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
    manual.disabled = Boolean(checking || installer) || saving;
    auto.disabled = saving;
    beta.disabled = saving || Boolean(installer);
    badge.hidden = !release;
    badge.textContent = release ? t('release_badge') + ' v' + release.version : '';
    $('launcherUpdateStatus').textContent = status ? t(status) : '';
    if (dialog.open && release) {
      const eligible = canInstall();
      install.hidden = !eligible;
      install.disabled = Boolean(installer?.cancelling || checking);
      install.textContent = t(installer ? 'release_setup_cancel' : 'release_setup');
      installStatus.hidden = !eligible || !installMessage;
      installStatus.textContent = installMessage ? t(installMessage) : '';
      // In installed mode the manual route is the release page, not a ZIP.
      $('launcherUpdateGithub').hidden = eligible;
      download.classList.toggle('primary', !eligible);
      download.classList.toggle('ghost', eligible);
      download.textContent = t(eligible ? 'release_setup_manual' : 'release_download');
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
    if (native && !installer && preferences.autoCheckUpdates) {
      timer = setTimeout(() => void check(false), Math.max(startupDelay, lastCheck + day - Date.now()));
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
  async function check(userRequested) {
    if (checking || installer || (!userRequested && !preferences.autoCheckUpdates)) return;
    clearTimeout(timer);
    const controller = new AbortController(); checking = controller;
    lastCheck = Date.now();
    status = userRequested ? 'release_checking' : ''; render();
    try {
      const candidate = await window.MAWReleaseData.check({ ...(config.releaseTarget || {}), currentVersion,
        includeBeta: preferences.includeBetaUpdates, signal: controller.signal, ...transport });
      if (controller.signal.aborted) return;
      // Don't replace an open dialog's candidate if a background refresh happens.
      if (dialog.open) return;
      release = candidate;
      installMessage = '';
      status = userRequested && !candidate ? 'release_current_ok' : '';
      if (candidate && userRequested && !$('settingsModal').classList.contains('hidden')
          && !$('settingsGeneralPanel').classList.contains('hidden') && !document.querySelector('dialog[open]')) openDialog(manual);
    } catch (error) {
      if (!controller.signal.aborted && userRequested) status = error?.code === 'github_rate_limit'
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
  async function toggleInstaller() {
    if (!dialog.open || !canInstall() || installer?.cancelling || checking) return;
    if (installer) {
      const pending = installer;
      pending.cancelling = true; render();
      const result = await app.callBackend('release_installer', { action: 'cancel' });
      if (result?.ok) { installer = null; installMessage = ''; }
      else { pending.cancelling = false; installMessage = 'release_setup_failed'; }
    } else {
      const pending = { version: release.version, cancelling: false };
      installer = pending; installMessage = 'release_setup_downloading';
      clearTimeout(timer); render();
      // Only identify the release. Native code selects and authenticates the
      // artifact independently; the webview cannot provide a path or command.
      const result = await app.callBackend('release_installer', { action: 'download', version: pending.version });
      if (installer !== pending || pending.cancelling) return;
      if (result?.ok && result.version === pending.version) installMessage = 'release_setup_ready';
      else {
        installer = null;
        installMessage = result?.code === 'busy' ? 'release_setup_busy'
          : result?.code === 'cancelled' ? '' : 'release_setup_failed';
      }
    }
    render(); schedule();
  }
  app.onInstallerInvalidated = () => {
    installer = null; installMessage = 'release_setup_failed';
    render(); schedule();
  };
  auto.addEventListener('change', changePreference); beta.addEventListener('change', changePreference);
  manual.addEventListener('click', () => void check(true)); badge.addEventListener('click', () => openDialog(badge));
  $('launcherUpdateLater').addEventListener('click', () => dialog.close());
  $('launcherUpdateGithub').addEventListener('click', () => openLink(release?.githubUrl));
  download.addEventListener('click', () => openLink(canInstall() ? release.githubUrl : release?.downloadUrl || release?.pageUrl));
  install.addEventListener('click', () => void toggleInstaller());
  // Keep the underlying settings panel open on Escape.
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => {
    loading?.abort(); loading = null; notes.replaceChildren(); notesStatus = '';
    if (previousFocus?.isConnected && !previousFocus.hidden) previousFocus.focus({ preventScroll: true });
  });
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  render(); schedule();
}, { once: true });
