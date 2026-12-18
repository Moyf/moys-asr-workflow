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
    const en = state.lang === 'en';
    const compare = $('openTranscriptCompare');
    const tab = $('toolboxPostprocessPrimaryTab');
    const toolbox = $('navToolbox');
    const drawerOpen = launcherRuntime.getActivePage() === 'toolbox';
    let target = toolbox;
    let message = en
      ? 'Open Toolbox. After you process subtitles, find Transcript compare and Timestamp compare below Results in the Subtitles tab.'
      : '点这里打开工具箱。在「字幕处理」里处理字幕后，就能在「处理结果」下找到「转写对比」和「时间码对比」。';
    if (drawerOpen && gallery.visible(compare)) {
      target = compare;
      message = en ? 'Click here to compare subtitle text. Use Timestamp compare beside it to compare cue times.'
        : '点这里对比字幕文字；要对比字幕起止时间，点旁边的「时间码对比」。';
    } else if (drawerOpen && gallery.visible(tab)) {
      target = tab;
      message = en ? 'After you process subtitles in this tab, look below Results for Transcript compare and Timestamp compare.'
        : '在这个标签页里处理字幕后，就能在「处理结果」下找到「转写对比」和「时间码对比」。';
    }
    if (!gallery.visible(target)) return;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    target.focus({ preventScroll: true });
    const delayMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
    if (delayMs) target.animate([
      { outline: '2px solid var(--accent)', outlineOffset: '3px' },
      { outline: '2px solid transparent', outlineOffset: '3px' },
    ], { duration: delayMs, easing: 'ease-out' });
    gallery.showCoachMark({ target, message, delayMs, title: en ? 'Comparison tools' : '对比工具',
      dismissLabel: en ? 'Got it' : '知道了' });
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
    },
    readyAndIdle: () => !state.initializing && !state.running && !state.serverStarting && !state.serverStopping
      && !state.toolboxBusy && !state.toolboxOpen && !state.localPreparing && !state.alignmentPreparing
      && !state.localRuntimeInstalling && !state.ocrRuntimeInstalling && !state.dropTarget
      && serverStatusMonitorState !== 'disconnected' && !gallery.visible($('errorNotice'))
      && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"]')]
        .some(gallery.visible),
  });
}, { once: true });
