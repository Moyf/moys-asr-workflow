import { featureBrowserStorage, featureControlVisible, mountGallery } from '../../shared/new-feats/gallery.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweLoadingProgress } from '../io/editor-loading-progress.js';
import { MaweHelpPanel } from './editor-help-panel.js';
import { MaweDom } from './editor-dom.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { showCoachMark, dismissCoachMark } from '../../shared/new-feats/coach-mark.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { isPlaybackActive } from '../media/editor-media-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweSettingsPanels } from './editor-settings-panels.js';

export function initEditorNewFeatures() {
  const entry = document.getElementById('editor-new-features');
  const config = MaweBoot.SERVER_CONFIG;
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
    : featureBrowserStorage('editor');
  const gapTarget = () => document.getElementById('gap-export-checkbox');
  const commandTarget = () => document.getElementById('command-palette-open');
  const cardCommands = {
    'Ctrl(Cmd)+K': 'command-palette', 'Ctrl(Cmd)+B': 'format-emphasis',
    'Ctrl(Cmd)+I': 'format-italic', 'Ctrl(Cmd)+/': 'format-muted',
    Z: 'trim-start', X: 'trim-end',
  };
  const keyLabel = key => {
    const command = MaweShortcuts.commands.find(entry => entry.id === cardCommands[key]);
    if (!command) return key.replace('Ctrl(Cmd)', AsrEditorUtils.modKeyLabel());
    return MaweShortcuts.bindings(command).map(MaweShortcuts.displayChord).join(' / ');
  };
  const paletteKey = () => keyLabel('Ctrl(Cmd)+K');
  const projectReady = () => {
    const waveform = MaweCoreState.waveformEditor;
    return (!config?.startupStatus || config.startupStatus === 'ready')
      && !isPlaybackActive()
      && !MaweState.projectLoadPending && !MaweLoadingProgress.editorLoadingDepth
      && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectCheckpointInFlight
      && !MaweInlineEdit.editingState && !MaweInlineEdit.extensionEditingState
      && !waveform?.hasCueDrag?.() && !waveform?.markerDrag && !waveform?.markerCreateDrag;
  };
  const coachCopy = {
    zh: {
      forge: ['字幕铁匠', '用这个开关控制手动合并字幕时的火花和音效。'],
      trim: ['其他符号', '在这里输入用空格隔开的标点。下方会预览拆分时会移除哪些符号。'],
      timing: ['文本打轴', '打开工具，粘贴文稿。点「开始连续输入」后，在波形上拖出每句话的时间范围。'],
      audio: ['预览音轨', '在这里选择要试听的音轨。切换不会改变工程选轨。'],
      audioProject: ['先打开多音轨工程', '选择关联多音轨媒体的工程，再到播放器音量旁选择「预览音轨」。'],
      overlay: ['重叠', '开启后，单选一条叠加字幕即可调整它的起止点。'],
      markers: ['标记', '开启标记后，双击标记轨的空白处添加标记，输入名称后按 Enter。'],
      help: ['回看新功能', '点这里打开新功能卡片。'],
      command: ['搜索命令', () => `点击这里${paletteKey() ? `，或按 ${paletteKey()}` : ''}，搜索要用的功能或设置。`],
      safe: ['显示安全区参考线', '打开后，视频预览里会显示 5% 和 10% 安全区参考线。'],
      diagnostics: ['编辑器性能诊断', '开启后复现卡顿，再回来点「复制诊断」。'],
      export: ['导出去空隙版本', '勾选后，再选你要的导出格式；已标记的空隙不会出现在导出结果里。'],
      gaps: ['先标记空隙', '点这里管理空隙。标记好要移除的空隙后，就能选择导出去空隙版本。'],
      import: ['先导入媒体', '导入音频或视频后，再标记要从导出中移除的空隙。'],
    },
    en: {
      forge: ['Subtitle Blacksmith', 'Use this switch to control sparks and sound effects when you merge cues manually.'],
      trim: ['Other symbols', 'Enter symbols here and check the preview below. Leave out any punctuation you want to keep.'],
      timing: ['Text timing', 'Open this tool and paste a script. Choose Start continuous input, then drag on the waveform for each cue.'],
      audio: ['Preview audio track', 'Choose a track to audition here. The project track stays the same.'],
      audioProject: ['Open a multi-track project', 'Choose a project linked to media with multiple audio tracks, then look beside the volume control.'],
      overlay: ['Overlap', 'With Overlap on, select one overlay cue to adjust its start and end.'],
      markers: ['Markers', 'With marker editing on, double-click an empty spot in the marker lane, type a name and press Enter.'],
      help: ['Revisit What’s New', 'Click here to open the new feature cards.'],
      command: ['Search commands', () => `Click here${paletteKey() ? ` or press ${paletteKey()}` : ''} to find an action or setting.`],
      safe: ['Show safe area guides', 'Turn this on to see the 5% and 10% guides in the video preview.'],
      diagnostics: ['Editor performance diagnostics', 'Turn this on, reproduce the slowdown, then come back and select Copy diagnostics.'],
      export: ['Export without gaps', 'Check this, then choose an export format to omit the gaps marked for removal.'],
      gaps: ['Mark gaps first', 'Open the gap panel and mark the gaps you want to omit before exporting.'],
      import: ['Import media first', 'Add audio or video before marking gaps to omit from your export.'],
    },
  };
  const focusAndFlash = (target, coach, highlight = target) => {
    if (!featureControlVisible(target)) return;
    target.focus({ preventScroll: true });
    MaweSettingsPanels.flashSettingsTarget(highlight);
    const english = MAWE_I18N?.language === 'en';
    const copy = coachCopy[english ? 'en' : 'zh'][coach];
    dismissCoachMark();
    if (!copy) return;
    const [title, message] = copy;
    showCoachMark({ target, placementAnchor: target.closest('label') || target, title,
      message: typeof message === 'function' ? message() : message,
      dismissLabel: english ? 'Got it' : '知道了', delayMs: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280 });
  };
  const toolbarAction = (id, coach) => ({
    available: () => featureControlVisible(document.getElementById(id)),
    run() {
      MaweHelpPanel.helpFloatingPanel.close();
      const target = document.getElementById(id);
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      focusAndFlash(target, coach);
    },
  });
  const previewAudio = () => document.getElementById('media-preview-audio-track');
  const multiTrackProject = toolbarAction('open-project', 'audioProject');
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
        if (!featureControlVisible(control)) return;
        control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        focusAndFlash(control, coach);
      },
    };
  };
  const runtimeVersion = document.getElementById('editor-about-version')?.textContent;
  const refresh = mountGallery({
    surface: 'editor',
    version: runtimeVersion,
    runtimeVersion,
    entry,
    shortcut: document.getElementById('editor-new-features-toolbar'),
    fallbackFocus: MaweDom.helpToggle,
    onFirstClose() {
      const target = MaweDom.helpToggle;
      if (!featureControlVisible(target) || target.getAttribute('aria-expanded') === 'true') return;
      const english = MAWE_I18N?.language === 'en';
      MaweSettingsPanels.flashSettingsTarget(target);
      showCoachMark({ target, title: english ? 'Help' : '帮助',
        message: english ? 'Reopen What’s New here.' : '可从这里重新查看新功能',
        dismissLabel: english ? 'Got it' : '知道了', delayMs: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280 });
    },
    mascotUrl: entry?.dataset.mascotUrl,
    storage,
    language: () => MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    keyLabel: key => keyLabel(key) || (MAWE_I18N.language === 'en' ? 'Unassigned' : '未分配'),
    actions: {
      textTimingEntry: toolbarAction('text-timing-manage', 'timing'),
      markerEntry: toolbarAction('markers-quick-toggle', 'markers'),
      overlayEntry: toolbarAction('overlay-quick-toggle', 'overlay'),
      previewAudioEntry: {
        available: () => Boolean(config?.previewAudioUrl && previewAudio()
          && (featureControlVisible(previewAudio()) || multiTrackProject.available())),
        run() {
          const menu = previewAudio();
          if (!featureControlVisible(menu)) return multiTrackProject.run();
          MaweHelpPanel.helpFloatingPanel.close();
          menu.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          focusAndFlash(menu, 'audio', menu.parentElement);
        },
      },
      splitTrimSettings: settingsAction('split-merge', 'split-trim-extra-symbols', 'trim'),
      mergeForgeSettings: settingsAction('easter-eggs', 'merge-forge-effect', 'forge'),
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
      locateGap: {
        available: () => true,
        run() {
          MaweHelpPanel.helpFloatingPanel.close();
          MaweSettingsPanels.setEditorSettingsPanelOpen(false);
          const target = gapTarget();
          if (featureControlVisible(target)) focusAndFlash(target, 'export', target.closest('label'));
          else {
            const gapTool = MaweCoreState.waveformEditor?.durationMs
              ? document.getElementById('gap-remove-manage') : null;
            const destination = [gapTool, document.getElementById('import-btn'), MaweDom.helpToggle].find(featureControlVisible);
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
          .some(featureControlVisible);
    },
  });
  document.addEventListener('mawe:languagechange', () => dismissCoachMark());
  MaweDom.helpPanel?.addEventListener('mawe:help-open', refresh);
}
