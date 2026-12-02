(() => {
  const entry = document.getElementById('editor-new-features');
  const config = MaweBoot.SERVER_CONFIG;
  const gallery = window.MawNewFeatures;
  async function preferenceRequest(patch) {
    const options = patch ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestToken: config.requestToken, patch }),
    } : { cache: 'no-store' };
    const response = await MaweHost.server.fetch('/api/new-features', options);
    if (!response.ok) throw new Error('Feature preferences unavailable');
    return response.json();
  }
  const storage = config
    ? { read: () => preferenceRequest(), write: preferenceRequest }
    : gallery.browserStorage('editor');
  const gapTarget = () => document.getElementById('gap-export-checkbox');
  const fileTarget = () => [MaweProjectSave.jsonNameEl, MaweProjectSave.mediaNameEl].find(gallery.visible);
  const closeSettings = () => MaweSettingsPanels.setEditorSettingsPanelOpen(false);
  gallery.mount({
    surface: 'editor',
    version: document.getElementById('editor-about-version')?.textContent,
    entry,
    storage,
    language: () => window.MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    actions: {
      browse: { available: () => entry?.isConnected },
      gapOption: { available: () => gallery.visible(gapTarget()), target: gapTarget, prepareFocus: closeSettings },
      fileName: { available: () => Boolean(fileTarget()), target: fileTarget, prepareFocus: closeSettings },
    },
    readyAndIdle: () => {
      const waveform = MaweCoreState.waveformEditor;
      return (!config?.startupStatus || config.startupStatus === 'ready')
        && !MaweKeyboardGuards.isPlaybackActive()
        && !MaweState.projectLoadPending && !MaweLoadingProgress.editorLoadingDepth
        && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectCheckpointInFlight
        && !MaweInlineEdit.editingState && !MaweInlineEdit.extensionEditingState
        && !waveform?.hasCueDrag?.() && !waveform?.markerDrag && !waveform?.markerCreateDrag
        && !document.querySelector('#onboarding-layer:not([hidden])')
        && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"], .gap-video-job:not([data-completed]), .hint-card[data-persistent]')]
          .some(gallery.visible);
    },
  });
})();
