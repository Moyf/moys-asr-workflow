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
    const [title, message] = {
      en: ['Comparison tools', 'Find Transcript compare and Timestamp compare under Comparison tools in Toolbox.'],
      zh: ['对比工具', '在工具箱左侧的「对比工具」里，可以打开「转写对比」和「时间码对比」。'],
      'zh-TW': ['比較工具', '在工具箱左側的「比較工具」裡，可以開啟「轉寫比較」和「時間碼比較」。'],
      ja: ['比較ツール', 'ツールボックス左側の「比較ツール」から文字起こしとタイムコードを比較できます。'],
    }[state.lang];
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
    const dismissLabel = { ja: '了解', en: 'Got it' }[state.lang] || '知道了';
    gallery.showCoachMark({ target, message, delayMs, title, dismissLabel });
  }
  function showSampleEntry() {
    const sample = $('openSampleProject');
    focusEntry(gallery.visible(sample) ? sample : $('navProjects'), t('open_sample_project'), {
      zh: '在「工程」页打开示例工程，使用新副本试试编辑器。',
      'zh-TW': '在「專案」頁開啟示例專案，使用新副本試試編輯器。',
      en: 'In Projects, click Open sample project to try the editor on a fresh copy.',
      ja: '「プロジェクト」からサンプルを開き、新しいコピーで編集を試せます。',
    }[state.lang]);
  }
  function showRecognitionEntry() {
    const entry = [$('asrConfigure'), $('navTranscribe')].find(gallery.visible);
    const message = {
      zh: '在「转写」页点「配置」，选择需要 API Key 的识别方式，再点「测试并保存」。',
      'zh-TW': '在「轉寫」頁點「配置」，選擇需要 API Key 的辨識方式，再點「測試並儲存」。',
      en: 'In Transcribe, select Configure, choose a source that needs an API key, then select Test and save.',
      ja: '「文字起こし」の「設定」で API キーが必要な音声認識方式を選び、「テストして保存」を押します。',
    };
    focusEntry(entry, t('asr_configure'), message[state.lang]);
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
