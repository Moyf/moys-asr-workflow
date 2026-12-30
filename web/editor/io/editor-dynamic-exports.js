import { MawePreviewAudio } from '../media/editor-preview-audio.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssFontAliases } from '../styles/editor-wiring-ass-font-aliases.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweGapRemovedMediaExport } from './editor-wiring-export-actions.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
export let MaweDynamicExports;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { runFcp7PngExport, waitForFcp7Fonts } from './editor-fcp7-png.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export function initMaweDynamicExports() {
  // 动态导出：FCP7XML、Lottie、Ograf 模态与导出。
  // 由 split-cluster codemod 自 editor.js 拆出。
  let fcp7SizeProjectEpoch = null;
  function updateFcp7RatioWarning() {
    const original = MaweExportSrt.currentAssVideoResolution();
    let size;
    try {
      size = MaweGapRemovedMediaExport.dynamicExportCanvasSize(
        document.getElementById('fcp7-export-resolution'), document.getElementById('fcp7-export-custom-width'),
        document.getElementById('fcp7-export-custom-height'), 8192, 1);
    } catch { /* Invalid inputs are reported when exporting. */ }
    document.getElementById('fcp7-export-ratio-warning').hidden = !original || !size
      || Math.abs(size.width * original.height / (size.height * original.width) - 1) < 0.001;
  }



  function closeFcp7ExportModal() {
    if (MaweDom.fcp7ExportModal.dataset.busy) return;
    MaweDom.fcp7ExportModal.classList.remove('show');
  }



  function openFcp7ExportModal() {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  commitCuePanelEdit();
  const extensionAvailable = AsrEditorUtils.TrackPolicy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'export');
  const overlayAvailable = AsrEditorUtils.TrackPolicy.isTrackEnabled(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA), 'export');
  const extensionOption = MaweDom.fcp7ExportSubtitleTracks.querySelector('option[value="main_and_extension"]');
  extensionOption.disabled = !extensionAvailable;
  const overlayOption = MaweDom.fcp7ExportSubtitleTracks.querySelector('option[value="overlay"]');
  overlayOption.disabled = !overlayAvailable;
  if (!extensionAvailable && MaweDom.fcp7ExportSubtitleTracks.value === 'main_and_extension') {
    MaweDom.fcp7ExportSubtitleTracks.value = 'main';
  }
  if (!overlayAvailable && MaweDom.fcp7ExportSubtitleTracks.value === 'overlay') {
    MaweDom.fcp7ExportSubtitleTracks.value = 'main';
  }
  MaweDom.fcp7ExportNativeText.checked = true;
  const projectEpoch = MaweProjectLoad.projectBindingEpoch;
  if (projectEpoch !== fcp7SizeProjectEpoch) {
    fcp7SizeProjectEpoch = projectEpoch;
    /** @type {HTMLSelectElement} */ (document.getElementById('fcp7-export-resolution')).value = '1920x1080';
    /** @type {HTMLInputElement} */ (document.getElementById('fcp7-export-custom-width')).value = '1920';
    /** @type {HTMLInputElement} */ (document.getElementById('fcp7-export-custom-height')).value = '1080';
    MaweGapRemovedMediaExport.applyMediaSizeToResolutionModal(
      document.getElementById('fcp7-export-resolution'), document.getElementById('fcp7-export-custom-size'),
      document.getElementById('fcp7-export-custom-width'), document.getElementById('fcp7-export-custom-height'));
  }
  updateFcp7Mode();
  updateFcp7RatioWarning();
  MaweDom.fcp7ExportModal.classList.add('show');
  document.getElementById('fcp7-export-format')?.focus();
}



  async function exportFcp7Xml() {
    MaweDom.fcp7ExportConfirm.disabled = true;
    document.getElementById('fcp7-export-status').textContent = '';
    document.getElementById('fcp7-export-progress').hidden = true;
    try {
      const durationMs = MawePreviewAudio?.originalDurationMs || MaweCoreState.waveformEditor?.sourceDurationMs
        || Math.round(Number(MaweCoreState.player?.duration) * 1000)
        || MaweBoot.DATA.waveform?.duration_ms
        || 0;
      const options = AsrEditorUtils.normalizeExportOptions({
        timelineMode: MaweGapRemoveUi?.usesGapExport?.() ? 'gap_removed' : 'source',
        fps: MaweDom.fcp7ExportFps.value,
        subtitleTracks: MaweDom.fcp7ExportSubtitleTracks.value,
        nativeTextObjects: MaweDom.fcp7ExportNativeText.checked,
        baseName: MaweBoot.FILENAME_BASE,
      });
      // FCP exports overlay stickers even when its text-track choice is main only.
      const overlay = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA);
      const includesOverlayText = options.nativeTextObjects && ['overlay', 'all'].includes(options.subtitleTracks);
      const includesOverlayStickers = overlay?.segments?.some(segment => segment.sticker_group_id);
      if (includesOverlayText || includesOverlayStickers) {
        AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'overlay');
      }
      const plan = AsrEditorUtils.buildProjectExportPlan(MaweBoot.DATA, {
        ...options,
        ...MaweSpeakerLabels.speakerLabelExportOptions(),
        assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
        durationMs: Math.round(durationMs),
      });
      const imageFormat = /** @type {HTMLSelectElement} */ (document.getElementById('fcp7-export-format')).value;
      if (imageFormat !== 'native') {
        const status = document.getElementById('fcp7-export-status');
        const progress = /** @type {HTMLProgressElement} */ (document.getElementById('fcp7-export-progress'));
        const size = MaweGapRemovedMediaExport.dynamicExportCanvasSize(
          document.getElementById('fcp7-export-resolution'), document.getElementById('fcp7-export-custom-width'),
            document.getElementById('fcp7-export-custom-height'), 8192, 1);
        if (size.width * size.height > 33554432) {
          throw new Error(MAWE_I18N.t('ui.image.size.cannot.exceed.33554432.pixels'));
        }
        const stop = document.getElementById('fcp7-export-stop');
        const controller = new AbortController();
        const projectGeneration = MaweState.projectLoadGeneration;
        const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
        const controls = [...MaweDom.fcp7ExportModal.querySelectorAll('input, select')]
          .map(element => ({ element, disabled: element.disabled }));
        controls.forEach(({ element }) => { element.disabled = true; });
        const showStatus = (text, fraction) => {
          status.textContent = text;
          progress.hidden = fraction == null;
          if (fraction != null) progress.value = Math.max(0, Math.min(1, fraction));
        };
        const stopExport = () => { controller.abort(); showStatus(MAWE_I18N.t('ui.stopping.image.subtitle.export')); };
        stop.hidden = false;
        stop.addEventListener('click', stopExport);
        MaweDom.fcp7ExportCancel.disabled = true;
        MaweDom.fcp7ExportModal.dataset.busy = 'true';
        try {
          await waitForFcp7Fonts(MaweAssFontAliases, controller.signal);
          if (controller.signal.aborted || projectGeneration !== MaweState.projectLoadGeneration
              || bindingEpoch !== MaweProjectLoad.projectBindingEpoch) {
            throw new DOMException('图片字幕导出已停止', 'AbortError');
          }
          const assOptions = { alignFirstStart: false, pngEventNames: true };
          const ass = options.timelineMode === 'gap_removed' && MaweGapRemoveData.getRemovedGapRanges().length
            ? MaweExportSrt.buildGapRemovedAss(assOptions) : MaweExportSrt.buildAss(assOptions);
          const layers = { main: [0], main_and_extension: [0, 1], extension: [1], overlay: [2], all: [0, 1, 2] }[options.subtitleTracks];
          const result = await runFcp7PngExport({ plan, ass, layers,
            includeMedia: /** @type {HTMLInputElement} */ (document.querySelector('input[name="fcp7-export-scope"]:checked')).value === 'media',
            imageFormat, size,
            config: MaweBoot.SERVER_CONFIG, signal: controller.signal,
            onProgress: (message, fraction) => showStatus(MAWE_I18N.feedback(message), fraction) });
          showStatus('');
          const success = document.createElement('span');
          success.className = 'fcp7-export-success';
          success.textContent = MAWE_I18N.t('ui.saved.count.subtitle.images.and.the.corresponding.xml.project')
            .replace('{count}', String(result.imageCount));
          const folder = document.createElement('button');
          folder.type = 'button';
          folder.className = 'fcp7-export-folder';
          folder.textContent = result.packagePath;
          folder.addEventListener('click', async () => {
            try {
              const response = await fetch(result.openFolderUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken }) });
              const payload = await response.json();
              if (!response.ok || payload.ok === false) throw new Error(MAWE_I18N.feedback(payload) || '无法打开导出文件夹');
            } catch (error) {
              MaweHint.flashHint(`${MAWE_I18N.t('ui.could.not.open.the.export.folder')}：${error.message}`, 'warning', { error });
            }
          });
          status.append(success, document.createElement('br'),
            document.createTextNode(MAWE_I18N.t('ui.click.to.open.the.export.folder')), folder);
          if (result.fontNotices?.length) status.append(document.createTextNode('\n' + result.fontNotices
            .map(message => MAWE_I18N.feedback(message)).join('\n')));
          MaweHint.flashHint(MAWE_I18N.t('ui.image.subtitle.xml.saved'), 'success');
        } catch (error) {
          showStatus(error?.name === 'AbortError' ? MAWE_I18N.t('ui.image.subtitle.export.stopped') : MAWE_I18N.t('feedback.image.subtitle.export.failed.0', MAWE_I18N.feedback(error)));
          if (error?.name === 'AbortError') return;
          throw error;
        } finally {
          stop.hidden = true;
          stop.removeEventListener('click', stopExport);
          MaweDom.fcp7ExportCancel.disabled = false;
          controls.forEach(({ element, disabled }) => { element.disabled = disabled; });
          delete MaweDom.fcp7ExportModal.dataset.busy;
        }
        return;
      }
      const [artifact] = AsrEditorUtils.buildFcp7ExportArtifacts(plan, options);
      closeFcp7ExportModal();
      const result = await MaweExportTimeline.downloadFile(
        artifact.content,
        artifact.filename,
        artifact.mime,
        { desc: 'FCP 7 XML', types: { 'application/xml': ['.xml'] } },
         { detailed: true },
      );
      const messages = {
        saved: [MAWE_I18N.t('ui.fcp.7.xml.was.saved'), 'success'],
        dispatched: [MAWE_I18N.t('ui.fcp.7.xml.download.was.dispatched'), 'success'],
        cancelled: [MAWE_I18N.t('ui.fcp.7.xml.save.was.cancelled'), 'invalid'],
        failed: [MAWE_I18N.t('ui.fcp.7.xml.save.failed'), 'warning'],
      };
      const [message, type] = messages[result.status] || messages.failed;
      MaweHint.flashHint(message, type);
    } catch (error) {
      MaweHint.flashHint(`${MAWE_I18N.t('ui.fcp.7.xml.export.failed')}：${error.message}`, 'warning', { error });
    } finally {
      MaweDom.fcp7ExportConfirm.disabled = false;
    }
  }

  function updateFcp7Mode() {
    const format = /** @type {HTMLSelectElement} */ (document.getElementById('fcp7-export-format')).value;
    const image = format !== 'native';
    document.getElementById('fcp7-export-png-options').hidden = !image;
    document.getElementById('fcp7-export-native-hint').hidden = image;
    MaweDom.fcp7ExportConfirm.textContent = (image ? MAWE_I18N.t('ui.export.xml.images') : MAWE_I18N.t('ui.export.xml'));
    document.getElementById('fcp7-export-format-hint').textContent = (format === 'webp'
      ? MAWE_I18N.t('ui.animated.sections.use.image.frames.static.sections.hold.one.2')
      : MAWE_I18N.t('ui.animated.sections.use.image.frames.static.sections.hold.one'));
    MaweDom.fcp7ExportNativeText.closest('label').style.display = image ? 'none' : '';
    document.getElementById('fcp7-export-description').textContent = MAWE_I18N.t('ui.export.an.fcp.7.xml.project.for.premiere.vegas');
    MaweDom.fcp7ExportSubtitleTracks.disabled = !image && !MaweDom.fcp7ExportNativeText.checked;
  }

  document.getElementById('fcp7-export-format').addEventListener('change', updateFcp7Mode);
  document.getElementById('fcp7-export-resolution').addEventListener('change', event => {
    document.getElementById('fcp7-export-custom-size').hidden = /** @type {HTMLSelectElement} */ (event.target).value !== 'custom';
    updateFcp7RatioWarning();
  });
  document.getElementById('fcp7-export-custom-width').addEventListener('input', updateFcp7RatioWarning);
  document.getElementById('fcp7-export-custom-height').addEventListener('input', updateFcp7RatioWarning);



  function lottieExportAvailable() {
    return Boolean(MaweBoot.SERVER_CONFIG?.canLottieExport && MaweBoot.SERVER_CONFIG?.lottieExportUrl);
  }



  function updateLottieExportButton() {
    const button = document.getElementById('download-lottie');
    if (!button) return;
    if (!button.dataset.originalTitle) button.dataset.originalTitle = button.dataset.title || button.title;
    const disabled = !lottieExportAvailable();
    button.classList.toggle('sticker-disabled', disabled);
    button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    button.title = disabled
      ? MAWE_I18N.t('ui.server.packaging.is.unavailable.open.the.project.via.server')
      : button.dataset.originalTitle;
  }



  function lottieExportBlocked() {
    if (lottieExportAvailable()) return false;
    MaweHint.flashHint(MAWE_I18N.t('ui.unavailable.here.dynamic.caption.lottie.export.requires.server.editor'), 'warning');
    return true;
  }



  function closeLottieExportModal() {
    MaweDom.lottieExportModal?.classList.remove('show');
  }



  function openLottieExportModal() {
  if (lottieExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  commitCuePanelEdit();
  const extensionOption = MaweDom.lottieExportTrack?.querySelector('option[value="extension"]');
  const extensionAvailable = AsrEditorUtils.TrackPolicy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'export');
  if (extensionOption) extensionOption.disabled = !extensionAvailable;
  if (!extensionAvailable && MaweDom.lottieExportTrack) MaweDom.lottieExportTrack.value = 'main';
  MaweGapRemovedMediaExport.applyMediaSizeToResolutionModal(
    MaweDom.lottieExportResolution, getMaweDomPanels().lottieExportCustomSize, getMaweDomPanels().lottieExportCustomWidth, getMaweDomPanels().lottieExportCustomHeight,
  );
  MaweDom.lottieExportModal?.classList.add('show');
  MaweDom.lottieExportTrack?.focus();
}



  function lottieExportCanvasSize() {
  return MaweGapRemovedMediaExport.dynamicExportCanvasSize(MaweDom.lottieExportResolution, getMaweDomPanels().lottieExportCustomWidth, getMaweDomPanels().lottieExportCustomHeight);
}



  async function exportLottieDynamicCaptions() {
    if (lottieExportBlocked()) return;
    MaweDom.lottieExportConfirm.disabled = true;
    try {
      const extension = MaweDom.lottieExportTrack?.value === 'extension';
      const track = extension ? MaweMultiSubtitleCore.getActiveExtensionTrack() : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      const sourceSegments = AsrEditorUtils.TrackPolicy.isTrackEnabled(track, 'export') ? track.segments : [];
      if (!Array.isArray(sourceSegments) || !sourceSegments.some((segment) => (
        !segment?.disabled && String(segment?.text || '').trim()
      ))) {
        throw new Error((extension ? MAWE_I18N.t('ui.the.current.secondary.subtitle.track.has.no.exportable.subtitles') : MAWE_I18N.t('ui.the.main.subtitle.track.has.no.exportable.subtitles')));
      }
      const gapRemoved = MaweGapRemoveUi?.usesGapExport?.() === true;
      const exportData = MaweExportSrt.buildDynamicCaptionExportData(sourceSegments, gapRemoved);
      if (!exportData) return;
      const { segments, durationMs } = exportData;
      if (!segments.some((segment) => !segment?.disabled && String(segment?.text || '').trim())) {
        throw new Error((extension ? MAWE_I18N.t('ui.the.current.secondary.subtitle.track.has.no.exportable.subtitles') : MAWE_I18N.t('ui.the.main.subtitle.track.has.no.exportable.subtitles')));
      }
      const size = lottieExportCanvasSize();
      const appearance = extension ? MaweAppearance.getExtensionSubtitleAppearance() : MaweAppearance.getSubtitleAppearance();
      const animation = AsrEditorUtils.buildLottieAnimation(segments, {
        durationMs: Math.round(durationMs),
        fps: MaweDom.lottieExportFps?.value || '30',
        renderMode: MaweDom.lottieExportRenderMode?.value || 'text',
        width: size.width,
        height: size.height,
        subtitle: { ...MaweAppearance.getPreviewGeometry(), ...appearance },
      });
      MaweHint.flashHint(MAWE_I18N.t('ui.generating.dynamic.caption.lottie'));
      const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.lottieExportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, animation }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(MAWE_I18N.feedback(error) || `服务器返回 ${response.status}`);
      }
      const blob = await response.blob();
      closeLottieExportModal();
      const suffix = extension ? '_extension' : '';
      const gapSuffix = gapRemoved ? `_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}` : '';
      const saved = await MaweExportTimeline.downloadFile(
        blob,
        `${MaweBoot.FILENAME_BASE}${suffix}${gapSuffix}_dynamic-caption.lottie`,
        'application/zip+dotlottie',
        { desc: 'Lottie 动态字幕', types: { 'application/zip+dotlottie': ['.lottie'] } },
      );
      if (saved) MaweHint.flashHint(MAWE_I18N.t('ui.dynamic.caption.lottie.generated'), 'success');
    } catch (error) {
      MaweHint.flashHint(`${MAWE_I18N.t('ui.dynamic.caption.lottie.export.failed')}：${error.message || error}`, 'warning', { error });
    } finally {
      MaweDom.lottieExportConfirm.disabled = false;
    }
  }



  function ografExportAvailable() {
    return Boolean(MaweBoot.SERVER_CONFIG?.canOgrafExport && MaweBoot.SERVER_CONFIG?.ografExportUrl);
  }



  function updateOgrafExportButton() {
    const button = document.getElementById('download-ograf');
    if (!button) return;
    if (!button.dataset.originalTitle) button.dataset.originalTitle = button.dataset.title || button.title;
    const disabled = !ografExportAvailable();
    button.classList.toggle('sticker-disabled', disabled);
    button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    button.title = disabled
      ? MAWE_I18N.t('ui.server.packaging.is.unavailable.open.the.project.via.server')
      : button.dataset.originalTitle;
  }



  function ografExportBlocked() {
    if (ografExportAvailable()) return false;
    MaweHint.flashHint(MAWE_I18N.t('ui.unavailable.here.ograf.dynamic.caption.export.requires.server.editor'), 'warning');
    return true;
  }



  function closeOgrafExportModal() {
    MaweDom.ografExportModal?.classList.remove('show');
  }



  function openOgrafExportModal() {
  if (ografExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  commitCuePanelEdit();
  const extensionOption = MaweDom.ografExportTrack?.querySelector('option[value="extension"]');
  const extensionAvailable = AsrEditorUtils.TrackPolicy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'export');
  if (extensionOption) extensionOption.disabled = !extensionAvailable;
  if (!extensionAvailable && MaweDom.ografExportTrack) MaweDom.ografExportTrack.value = 'main';
  MaweGapRemovedMediaExport.applyMediaSizeToResolutionModal(
    MaweDom.ografExportResolution, getMaweDomPanels().ografExportCustomSize, getMaweDomPanels().ografExportCustomWidth, getMaweDomPanels().ografExportCustomHeight,
  );
  MaweDom.ografExportModal?.classList.add('show');
  MaweDom.ografExportTrack?.focus();
}



  function ografExportCanvasSize() {
  return MaweGapRemovedMediaExport.dynamicExportCanvasSize(MaweDom.ografExportResolution, getMaweDomPanels().ografExportCustomWidth, getMaweDomPanels().ografExportCustomHeight);
}



  async function exportOgrafDynamicCaptions() {
    if (ografExportBlocked()) return;
    MaweDom.ografExportConfirm.disabled = true;
    try {
      const extension = MaweDom.ografExportTrack?.value === 'extension';
      const track = extension ? MaweMultiSubtitleCore.getActiveExtensionTrack() : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      const sourceSegments = AsrEditorUtils.TrackPolicy.isTrackEnabled(track, 'export') ? track.segments : [];
      if (!Array.isArray(sourceSegments) || !sourceSegments.some((segment) => (
        !segment?.disabled && String(segment?.text || '').trim()
      ))) {
        throw new Error((extension ? MAWE_I18N.t('ui.the.current.secondary.subtitle.track.has.no.exportable.subtitles') : MAWE_I18N.t('ui.the.main.subtitle.track.has.no.exportable.subtitles')));
      }
      const gapRemoved = MaweGapRemoveUi?.usesGapExport?.() === true;
      const exportData = MaweExportSrt.buildDynamicCaptionExportData(sourceSegments, gapRemoved);
      if (!exportData) return;
      const { segments, durationMs } = exportData;
      if (!segments.some((segment) => !segment?.disabled && String(segment?.text || '').trim())) {
        throw new Error((extension ? MAWE_I18N.t('ui.the.current.secondary.subtitle.track.has.no.exportable.subtitles') : MAWE_I18N.t('ui.the.main.subtitle.track.has.no.exportable.subtitles')));
      }
      const size = ografExportCanvasSize();
      const appearance = extension ? MaweAppearance.getExtensionSubtitleAppearance() : MaweAppearance.getSubtitleAppearance();
      const graphic = AsrEditorUtils.buildOgrafGraphic(segments, {
        durationMs: Math.round(durationMs),
        fps: MaweDom.ografExportFps?.value || '30',
        width: size.width,
        height: size.height,
        subtitle: { ...MaweAppearance.getPreviewGeometry(), ...appearance },
      });
      MaweHint.flashHint(MAWE_I18N.t('ui.generating.dynamic.caption.ograf.zip'));
      const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.ografExportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, graphic }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(MAWE_I18N.feedback(error) || `服务器返回 ${response.status}`);
      }
      const blob = await response.blob();
      closeOgrafExportModal();
      const suffix = extension ? '_extension' : '';
      const gapSuffix = gapRemoved ? `_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}` : '';
      const saved = await MaweExportTimeline.downloadFile(
        blob,
        `${MaweBoot.FILENAME_BASE}${suffix}${gapSuffix}_dynamic-caption.ograf.zip`,
        'application/zip',
        { desc: 'OGraf 动态字幕', types: { 'application/zip': ['.zip'] } },
      );
      if (saved) MaweHint.flashHint(MAWE_I18N.t('ui.dynamic.caption.ograf.zip.generated.extract.it.first'), 'success');
    } catch (error) {
      MaweHint.flashHint(`${MAWE_I18N.t('ui.dynamic.caption.ograf.zip.export.failed')}：${error.message || error}`, 'warning', { error });
    } finally {
      MaweDom.ografExportConfirm.disabled = false;
    }
  }

  MaweDynamicExports = Object.freeze({
    closeFcp7ExportModal,
    openFcp7ExportModal,
    exportFcp7Xml,
    lottieExportAvailable,
    updateLottieExportButton,
    lottieExportBlocked,
    closeLottieExportModal,
    openLottieExportModal,
    lottieExportCanvasSize,
    exportLottieDynamicCaptions,
    ografExportAvailable,
    updateOgrafExportButton,
    ografExportBlocked,
    closeOgrafExportModal,
    openOgrafExportModal,
    ografExportCanvasSize,
    exportOgrafDynamicCaptions
  });
}
