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
  const commandTarget = () => document.getElementById('command-palette-open');
  const projectReady = () => {
    const waveform = MaweCoreState.waveformEditor;
    return (!config?.startupStatus || config.startupStatus === 'ready')
      && !MaweKeyboardGuards.isPlaybackActive()
      && !MaweState.projectLoadPending && !MaweLoadingProgress.editorLoadingDepth
      && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectCheckpointInFlight
      && !MaweInlineEdit.editingState && !MaweInlineEdit.extensionEditingState
      && !waveform?.hasCueDrag?.() && !waveform?.markerDrag && !waveform?.markerCreateDrag;
  };
  const focusAndFlash = (target, highlight = target) => {
    if (!gallery.visible(target)) return;
    target.focus();
    MaweSettingsPanels.flashSettingsTarget(highlight);
  };
  const settingsAction = (name, id) => {
    const tabId = `editor-settings-tab-${name}`;
    const target = () => {
      const tab = document.getElementById(tabId);
      const page = document.getElementById(tab?.getAttribute('aria-controls') || '');
      const control = document.getElementById(id);
      if (!tab || tab.hidden || !page?.contains(control) || control.matches(':disabled, [aria-disabled="true"]')) return null;
      // The dialog and inactive page are hidden until opened; a hidden subtree inside the page is unavailable.
      const hidden = control.closest('[hidden], [inert]');
      return hidden !== page && page.contains(hidden) ? null : control;
    };
    return {
      available: () => Boolean(target()),
      run() {
        MaweHelpPanel.helpFloatingPanel.close();
        MaweSettingsPanels.openEditorSettingsAtTab(tabId);
        const control = target();
        if (!gallery.visible(control)) return;
        control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        focusAndFlash(control);
      },
    };
  };
  const runtimeVersion = document.getElementById('editor-about-version')?.textContent;
  const refresh = gallery.mount({
    surface: 'editor',
    version: runtimeVersion,
    runtimeVersion,
    entry,
    shortcut: document.getElementById('editor-new-features-toolbar'),
    fallbackFocus: MaweDom.helpToggle,
    mascotUrl: entry?.dataset.mascotUrl,
    storage,
    language: () => window.MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    modKeyLabel: window.AsrEditorUtils.modKeyLabel,
    actions: {
      safeAreaSettings: settingsAction('subtitle-preview', 'safe-area-guides-toggle'),
      diagnosticsSettings: settingsAction('developer', 'editor-performance-diagnostics'),
      helpEntry: {
        available: () => entry?.isConnected,
        run() {
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          MaweHelpPanel.helpFloatingPanel.open();
          focusAndFlash(entry);
        },
      },
      addGap: {
        available: () => true,
        run() {
          MaweHelpPanel.helpFloatingPanel.close();
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          if (projectReady()) MaweGapRemoveUi.addOpeningDemoGap();
          else MaweHint.flashHint('请等当前操作完成后再试。', 'invalid');
          const target = gapTarget();
          if (gallery.visible(target)) focusAndFlash(target, target.closest('label'));
          else {
            const gapTool = MaweCoreState.waveformEditor?.durationMs
              ? document.getElementById('gap-remove-manage') : null;
            focusAndFlash([gapTool, document.getElementById('import-btn'), MaweDom.helpToggle].find(gallery.visible));
          }
        },
      },
      commandEntry: {
        available: () => commandTarget()?.isConnected,
        run() {
          MaweHelpPanel.helpFloatingPanel.close();
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          focusAndFlash(commandTarget());
        },
      },
    },
    readyAndIdle: () => {
      return projectReady()
        && !document.querySelector('#onboarding-layer:not([hidden])')
        && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"], .gap-video-job:not([data-completed]), .hint-card[data-persistent]')]
          .some(gallery.visible);
    },
  });
  MaweDom.helpPanel?.addEventListener('mawe:help-open', refresh);
})();
