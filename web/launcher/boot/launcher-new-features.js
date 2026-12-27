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
  function showComparisonEntry() {
    const en = state.lang === 'en';
    const compare = $('openTranscriptCompare');
    const tab = $('toolboxPostprocessPrimaryTab');
    const fab = $('toolboxFab');
    const drawerOpen = fab?.getAttribute('aria-expanded') === 'true';
    let target = fab;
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
    focusEntry($('openSampleProject'), en ? 'Open sample project' : '打开示例工程',
      en ? 'Click here to open an editable copy in the desktop Launcher. Save and stop any active editor first.'
        : '在桌面启动器点这里，打开可编辑的示例副本。如果编辑器正在运行，请先保存并停止服务器。');
  }
  function showKeyEntry() {
    const en = state.lang === 'en';
    const test = $('testSaveSettings');
    if (gallery.visible(test)) {
      focusEntry(test, en ? 'Test and save' : '测试并保存',
        en ? 'Enter your key first. Only a successful test replaces the saved key.'
          : '先填入密钥，再点这里。测试成功才会替换保存的密钥。');
    } else {
      focusEntry($('provider'), en ? 'Recognition source' : '识别方式',
        en ? 'Choose a source that needs an API key to see Test and save.'
          : '选择需要 API Key 的识别方式，密钥旁就会出现「测试并保存」。');
    }
  }
  function showLocalEntry() {
    const en = state.lang === 'en';
    const link = $('openLocalModelSettings');
    if (gallery.visible(link)) {
      focusEntry(link, en ? 'AI models' : 'AI 模型',
        en ? 'Open these settings and expand Preparation checklist under Local recognition models.'
          : '点这里打开设置，在「本地识别模型」下展开「准备清单」。');
    } else {
      focusEntry($('provider'), en ? 'Recognition source' : '识别方式',
        en ? 'Choose Local models (Beta) and a model, then follow the AI models link.'
          : '选择「本地模型（Beta）」和要用的模型，再点「AI 模型」查看准备清单。');
    }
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
      comparisonEntry: { available: () => !!$('toolboxFab'), run: showComparisonEntry },
      sampleEntry: { available: () => gallery.visible($('openSampleProject')), run: showSampleEntry },
      keyEntry: {
        available: () => gallery.visible($('testSaveSettings')) || gallery.visible($('provider')),
        run: showKeyEntry,
      },
      localPlanEntry: {
        available: () => Boolean($('provider')?.querySelector('option[value="local"]') && $('localPreparePlan')
          && (gallery.visible($('openLocalModelSettings')) || gallery.visible($('provider')))),
        run: showLocalEntry,
      },
      updateSettings: {
        available: () => Boolean(state.config && $('launcherUpdateSettings')?.contains($('launcherCheckUpdates'))),
        run: () => openSettings('launcherUpdateSettings', 'launcherCheckUpdates'),
      },
    },
    readyAndIdle: () => !state.initializing && !state.running && !state.serverStarting && !state.serverStopping
      && !state.toolboxBusy && !state.toolboxOpen && !state.localPreparing && !state.alignmentPreparing
      && !state.localRuntimeInstalling && !state.ocrRuntimeInstalling && !state.dropTarget
      && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"]')]
        .some(gallery.visible),
  });
}, { once: true });
