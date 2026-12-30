window.addEventListener('mawlauncherready', () => {
  const entry = $('launcher-new-features');
  const gallery = window.MawNewFeatures;
  $('helpWhatsNew')?.addEventListener('click', () => entry.click());
  async function preferenceRequest(patch) {
    const result = await api.new_feature_preferences(patch ? { patch } : {});
    if (!result?.ok) throw new Error('Feature preferences unavailable');
    return result.preferences;
  }
  const storage = launcherRuntime.backend === 'real'
    ? { read: () => preferenceRequest(), write: preferenceRequest }
    : gallery.browserStorage('launcher');
  function showComparisonEntry() {
    const compare = $('openTranscriptCompare');
    const inToolbox = launcherRuntime.getActivePage() === 'toolbox';
    const target = inToolbox && gallery.visible(compare) ? compare : $('navToolbox');
    const title = t('coach_comparison_title');
    const message = t('coach_comparison_hint');
    focusEntry(target, title, message);
  }
  function focusEntry(target, title, message) {
    if (!gallery.visible(target)) return;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    target.focus({ preventScroll: true });
    const delayMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
    if (delayMs) target.animate([
      { outline: '2px solid var(--accent)', outlineOffset: '3px' },
      { outline: '2px solid transparent', outlineOffset: '3px' },
    ], { duration: delayMs, easing: 'ease-out' });
    const dismissLabel = t('coach_dismiss');
    gallery.showCoachMark({ target, message, delayMs, title, dismissLabel });
  }
  function showSampleEntry() {
    const sample = $('openSampleProject');
    focusEntry(gallery.visible(sample) ? sample : $('navProjects'), t('open_sample_project'), t('coach_sample_hint'));
  }
  function showRecognitionEntry() {
    const entry = [$('asrConfigure'), $('navTranscribe')].find(gallery.visible);
    const message = t('coach_recognition_hint');
    focusEntry(entry, t('asr_configure'), message);
  }
  const runtimeVersion = $('appVersion')?.textContent;
  gallery.mount({
    surface: 'launcher',
    version: runtimeVersion,
    runtimeVersion,
    entry,
    storage,
    language: () => state.lang,
    actions: {
      browse: { available: () => gallery.visible(entry) },
      comparisonEntry: { available: () => !!$('navToolbox'), run: showComparisonEntry },
      sampleEntry: { available: () => !!$('openSampleProject'), run: showSampleEntry },
      keyEntry: { available: () => !!$('testSaveSettings'), run: showRecognitionEntry },
      localPlanSettings: {
        available: () => Boolean(managedLocalModel() && $('localPlanSummary')),
        run: () => openSettings('localPreparePlan', 'localPlanSummary'),
      },
      updateSettings: {
        available: () => Boolean(state.config && $('launcherUpdateSettings')?.contains($('launcherCheckUpdates'))),
        run: () => openSettings('launcherUpdateSettings', 'launcherCheckUpdates'),
      },
    },
    readyAndIdle: () => !state.initializing && !state.running && !state.serverStarting && !state.serverStopping
      && !state.toolboxBusy && !state.toolboxOpen && !state.localPreparing && !state.alignmentPreparing
      && !state.localRuntimeInstalling && !state.ocrRuntimeInstalling && !state.dropTarget
      && serverStatusMonitorState !== 'disconnected' && !gallery.visible($('errorNotice'))
      && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"]')]
        .some(gallery.visible),
  });
}, { once: true });
