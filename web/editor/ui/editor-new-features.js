import { featureBrowserStorage, featureControlVisible, mountGallery } from '../../shared/new-feats/gallery.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweLoadingProgress } from '../io/editor-loading-progress.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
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
  const fileTarget = () => [MaweProjectSave.jsonNameEl, MaweProjectSave.mediaNameEl].find(featureControlVisible);
  const closeSettings = () => MaweSettingsPanels.setEditorSettingsPanelOpen(false);
  mountGallery({
    surface: 'editor',
    version: document.getElementById('editor-about-version')?.textContent,
    entry,
    storage,
    language: () => MAWE_I18N?.language,
    languageEvent: 'mawe:languagechange',
    actions: {
      browse: { available: () => entry?.isConnected },
      gapOption: { available: () => featureControlVisible(gapTarget()), target: gapTarget, prepareFocus: closeSettings },
      fileName: { available: () => Boolean(fileTarget()), target: fileTarget, prepareFocus: closeSettings },
    },
    readyAndIdle: () => {
      const waveform = MaweCoreState.waveformEditor;
      return (!config?.startupStatus || config.startupStatus === 'ready')
        && !isPlaybackActive()
        && !MaweState.projectLoadPending && !MaweLoadingProgress.editorLoadingDepth
        && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectCheckpointInFlight
        && !MaweInlineEdit.editingState && !MaweInlineEdit.extensionEditingState
        && !waveform?.hasCueDrag?.() && !waveform?.markerDrag && !waveform?.markerCreateDrag
        && !document.querySelector('#onboarding-layer:not([hidden])')
        && ![...document.querySelectorAll('[role="dialog"], dialog[open], [aria-expanded="true"][aria-haspopup="menu"], .gap-video-job:not([data-completed]), .hint-card[data-persistent]')]
          .some(featureControlVisible);
    },
  });
}
