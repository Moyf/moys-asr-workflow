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
  const palette = MaweShortcuts.commands.find(entry => entry.id === 'command-palette');
  const paletteKey = () => MaweShortcuts.bindings(palette).map(MaweShortcuts.displayChord).join(' / ');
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
      help: ['回看新功能', '点这里打开新功能卡片。'],
      command: ['搜索命令', () => `点击这里${paletteKey() ? `，或按 ${paletteKey()}` : ''}，搜索要用的功能或设置。`],
      safe: ['显示安全区参考线', '打开后，视频预览里会显示 5% 和 10% 安全区参考线。'],
      diagnostics: ['编辑器性能诊断', '开启后复现卡顿，再回来点「复制诊断」。'],
      export: ['导出去空隙版本', '勾选后，再选你要的导出格式；已标记的空隙不会出现在导出结果里。'],
      gaps: ['先标记空隙', '点这里管理空隙。标记好要移除的空隙后，就能选择导出去空隙版本。'],
      import: ['先导入媒体', '导入音频或视频后，再标记要从导出中移除的空隙。'],
    },
    'zh-TW': {
      help: ['回看新功能', '點這裡開啟新功能卡片。'],
      command: ['搜尋命令', () => `點選這裡${paletteKey() ? `，或按 ${paletteKey()}` : ''}，搜尋要用的功能或設定。`],
      safe: ['顯示安全區參考線', '開啟後，影片預覽裡會顯示 5% 和 10% 安全區參考線。'],
      diagnostics: ['編輯器效能診斷', '開啟後復現卡頓，再回來點「複製診斷」。'],
      export: ['匯出去空隙版本', '勾選後，再選你要的匯出格式；已標記的空隙不會出現在匯出結果裡。'],
      gaps: ['先標記空隙', '點這裡管理空隙。標記好要移除的空隙後，就能選擇匯出去空隙版本。'],
      import: ['先匯入媒體', '匯入音訊或影片後，再標記要從匯出中移除的空隙。'],
    },
    ja: {
      help: ['新機能を見直す', 'ここをクリックして新機能カードを開きます。'],
      command: ['コマンドを検索', () => 'ここをクリック' + (paletteKey() ? '、または ' + paletteKey() + ' を押' : '') + 'して、操作や設定を検索します。'],
      safe: ['セーフエリアのガイドを表示', 'オンにすると、動画のプレビューに 5% と 10% のガイドが表示されます。'],
      diagnostics: ['エディターのパフォーマンス診断', 'オンにして問題を再現し、ここに戻って「診断情報をコピー」を押します。'],
      export: ['空白区間を除いて書き出す', 'オンにして形式を選択すると、除外対象の空白区間を省いて書き出せます。'],
      gaps: ['空白区間を指定', 'ここで空白区間を管理します。取り除く範囲を指定してから書き出します。'],
      import: ['先にメディアを読み込む', '音声または動画を読み込んでから、書き出しで除外する空白区間を指定します。'],
    },
    en: {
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
    const locale = MAWE_I18N?.language;
    const copy = (coachCopy[locale] || coachCopy.zh)[coach];
    dismissCoachMark();
    if (!copy) return;
    const [title, message] = copy;
    showCoachMark({ target, placementAnchor: target.closest('label') || target, title,
      message: typeof message === 'function' ? message() : message,
      dismissLabel: { en: 'Got it', ja: '了解' }[locale] || '知道了',
      delayMs: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1200 });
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
    mascotUrl: entry?.dataset.mascotUrl,
    storage,
    language: () => MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    modKeyLabel: AsrEditorUtils.modKeyLabel,
    paletteKey,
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
