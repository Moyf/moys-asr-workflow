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
    const [title, message, dismissLabel] = {
      en: ['Comparison tools', 'Find Transcript compare and Timestamp compare under Comparison tools in Toolbox.', 'Got it'],
      zh: ['对比工具', '在工具箱左侧的「对比工具」里，可以打开「转写对比」和「时间码对比」。', '知道了'],
      'zh-TW': ['比較工具', '在工具箱左側的「比較工具」裡，可以開啟「轉寫比較」和「時間碼比較」。', '知道了'],
      ja: ['比較ツール', 'ツールボックス左側の「比較ツール」から文字起こしとタイムコードを比較できます。', '了解'],
    }[state.lang];
    if (!gallery.visible(target)) return;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    target.focus({ preventScroll: true });
    const delayMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
    if (delayMs) target.animate([
      { outline: '2px solid var(--accent)', outlineOffset: '3px' },
      { outline: '2px solid transparent', outlineOffset: '3px' },
    ], { duration: delayMs, easing: 'ease-out' });
    gallery.showCoachMark({ target, message, delayMs, title, dismissLabel });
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
