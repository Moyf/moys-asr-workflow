window.addEventListener('mawlauncherready', () => {
  const entry = $('launcher-new-features');
  const gallery = window.MawNewFeatures;
  async function preferenceRequest(patch) {
    const result = await api.new_feature_preferences(patch ? { patch } : {});
    if (!result?.ok) throw new Error('Feature preferences unavailable');
    return result.preferences;
  }
  const storage = window.MAWLauncher.backend === 'real'
    ? { read: () => preferenceRequest(), write: preferenceRequest }
    : gallery.browserStorage('launcher');
  const runtimeVersion = $('appVersion')?.textContent;
  gallery.mount({
    surface: 'launcher',
    version: runtimeVersion,
    runtimeVersion,
    entry,
    storage,
    language: () => state.lang,
    actions: { browse: { available: () => gallery.visible(entry) } },
    readyAndIdle: () => !state.initializing && !state.running && !state.serverStarting && !state.serverStopping
      && !state.toolboxBusy && !state.toolboxOpen && !state.localPreparing && !state.alignmentPreparing
      && !state.localRuntimeInstalling && !state.ocrRuntimeInstalling && !state.dropTarget
      && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"]')]
        .some(gallery.visible),
  });
}, { once: true });
