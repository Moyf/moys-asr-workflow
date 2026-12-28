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
    const inToolbox = launcherRuntime.getActivePage() === 'toolbox';
    const target = inToolbox ? compare : $('navToolbox');
    const message = en
      ? 'Find Transcript compare and Timestamp compare under Comparison tools in Toolbox.'
      : '在工具箱左侧的「对比工具」里，可以打开「转写对比」和「时间码对比」。';
    focusEntry(target, en ? 'Comparison tools' : '对比工具', message);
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
    gallery.showCoachMark({ target, message, delayMs, title,
      dismissLabel: state.lang === 'en' ? 'Got it' : '知道了' });
  }
  function showSampleEntry() {
    const en = state.lang === 'en';
    const sample = $('openSampleProject');
    focusEntry(gallery.visible(sample) ? sample : $('navProjects'), en ? 'Open sample project' : '打开示例工程',
      en ? 'In Projects, click Open sample project to try the editor on a fresh copy.'
        : '在「工程」页点「打开示例工程」，用一份新副本体验编辑器。');
  }
  function showRecognitionEntry(local) {
    const en = state.lang === 'en';
    const target = $(local ? 'openLocalModelSettings' : 'testSaveSettings');
    if (gallery.visible(target)) {
      if (local) {
        focusEntry(target, en ? 'AI models' : 'AI 模型',
          en ? 'Open Local recognition models and expand Preparation checklist.'
            : '点这里打开设置，在「本地识别模型」下展开「准备清单」。');
      } else {
        focusEntry(target, en ? 'Test and save' : '测试并保存',
          en ? 'Enter your key. Only a successful test replaces the saved key.'
            : '先填入密钥。测试成功才会替换已保存的密钥。');
      }
      return;
    }
    const entry = [$('provider'), $('recognitionExpand'), $('navTranscribe')].find(gallery.visible);
    const message = local
      ? (en ? 'Under Transcribe, open All settings and choose Local models (Beta), then AI models.'
        : '到「转写」页展开全部设置，选择「本地模型（Beta）」，再点「AI 模型」。')
      : (en ? 'Under Transcribe, open All settings and choose a source that requires an API key.'
        : '到「转写」页展开全部设置，选择需要 API Key 的识别方式。');
    focusEntry(entry, en ? 'Recognition source' : '识别方式', message);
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
      keyEntry: { available: () => !!$('testSaveSettings'), run: () => showRecognitionEntry(false) },
      localPlanEntry: {
        available: () => Boolean($('provider')?.querySelector('option[value="local"]') && $('localPreparePlan')),
        run: () => showRecognitionEntry(true),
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
