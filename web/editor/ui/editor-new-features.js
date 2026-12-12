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
  const coachCopy = {
    zh: {
      help: ['回看新功能', '点这里打开新功能卡片。'],
      command: ['搜索命令', () => `点击这里，或按 ${window.AsrEditorUtils.modKeyLabel()}+K，搜索要用的功能或设置。`],
      safe: ['显示安全区参考线', '打开后，视频预览里会显示 5% 和 10% 安全区参考线。'],
      diagnostics: ['编辑器性能诊断', '开启后复现卡顿，再回来点「复制诊断」。'],
      export: ['导出去空隙版本', '勾选后，再选你要的导出格式；已标记的空隙不会出现在导出结果里。'],
      gaps: ['先标记空隙', '点这里管理空隙。标记好要移除的空隙后，就能选择导出去空隙版本。'],
      import: ['先导入媒体', '导入音频或视频后，再标记要从导出中移除的空隙。'],
    },
    en: {
      help: ['Revisit What’s New', 'Click here to open the new feature cards.'],
      command: ['Search commands', () => `Click here or press ${window.AsrEditorUtils.modKeyLabel()}+K to find an action or setting.`],
      safe: ['Show safe area guides', 'Turn this on to see the 5% and 10% guides in the video preview.'],
      diagnostics: ['Editor performance diagnostics', 'Turn this on, reproduce the slowdown, then come back and select Copy diagnostics.'],
      export: ['Export without gaps', 'Check this, then choose an export format to omit the gaps marked for removal.'],
      gaps: ['Mark gaps first', 'Open the gap panel and mark the gaps you want to omit before exporting.'],
      import: ['Import media first', 'Add audio or video before marking gaps to omit from your export.'],
    },
  };
  const focusAndFlash = (target, coach, highlight = target) => {
    if (!gallery.visible(target)) return;
    target.focus({ preventScroll: true });
    MaweSettingsPanels.flashSettingsTarget(highlight);
    const english = window.MAWE_I18N?.language === 'en';
    const copy = coachCopy[english ? 'en' : 'zh'][coach];
    gallery.dismissCoachMark();
    if (!copy) return;
    const [title, message] = copy;
    gallery.showCoachMark({ target, placementAnchor: target.closest('label') || target, title,
      message: typeof message === 'function' ? message() : message,
      dismissLabel: english ? 'Got it' : '知道了', delayMs: 280 });
  };
  const settingsAction = (name, id, coach) => {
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
        focusAndFlash(control, coach);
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
    onFirstClose() {
      const target = MaweDom.helpToggle;
      if (!gallery.visible(target) || target.getAttribute('aria-expanded') === 'true') return;
      const english = window.MAWE_I18N?.language === 'en';
      MaweSettingsPanels.flashSettingsTarget(target);
      gallery.showCoachMark({ target, title: english ? 'Help' : '帮助',
        message: english ? 'Reopen What’s New here.' : '可从这里重新查看新功能',
        dismissLabel: english ? 'Got it' : '知道了', delayMs: 280 });
    },
    mascotUrl: entry?.dataset.mascotUrl,
    storage,
    language: () => window.MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    modKeyLabel: window.AsrEditorUtils.modKeyLabel,
    actions: {
      safeAreaSettings: settingsAction('subtitle-preview', 'safe-area-guides-toggle', 'safe'),
      diagnosticsSettings: settingsAction('developer', 'editor-performance-diagnostics', 'diagnostics'),
      helpEntry: {
        available: () => entry?.isConnected,
        run() {
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          MaweHelpPanel.helpFloatingPanel.open();
          focusAndFlash(entry, 'help');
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
          if (gallery.visible(target)) focusAndFlash(target, 'export', target.closest('label'));
          else {
            const gapTool = MaweCoreState.waveformEditor?.durationMs
              ? document.getElementById('gap-remove-manage') : null;
            const destination = [gapTool, document.getElementById('import-btn'), MaweDom.helpToggle].find(gallery.visible);
            focusAndFlash(destination, destination === gapTool ? 'gaps' : destination?.id === 'import-btn' ? 'import' : null);
          }
        },
      },
      commandEntry: {
        available: () => commandTarget()?.isConnected,
        run() {
          MaweHelpPanel.helpFloatingPanel.close();
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          focusAndFlash(commandTarget(), 'command');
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
  document.addEventListener('mawe:languagechange', () => gallery.dismissCoachMark());
  MaweDom.helpPanel?.addEventListener('mawe:help-open', refresh);
})();
