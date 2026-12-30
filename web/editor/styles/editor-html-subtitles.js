import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweExportSrt } from '../io/editor-export-srt.js';
import { measureContainedDisplayRect } from '../media/editor-safe-area-guides.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAssManagerWiring } from './editor-wiring-ass-manager.js';
import {
  drawHtmlSubtitles, HTML_STYLE_PRESETS, HTML_STYLE_RANGES, htmlSubtitlePng,
  htmlSubtitleTimeline, MAX_STYLE_IMAGE_CHARS, normalizeHtmlStyle,
} from './html-subtitle-renderer.js';

let view;
const cleanStyle = () => normalizeHtmlStyle(MaweBoot.DATA.preview?.html_style);
export const htmlSubtitleEnabled = () => MaweBoot.DATA?.preview?.html_style?.enabled === true;

export function disableHtmlSubtitleMode() {
  if (htmlSubtitleEnabled()) {
    MaweBoot.DATA.preview.html_style = { ...MaweBoot.DATA.preview.html_style, enabled: false };
  }
}

function selectTracks(surface) {
  const tracks = AsrEditorUtils.TrackPolicy.selectTracks(MaweBoot.DATA, 'all', surface);
  return surface === 'export' ? tracks : tracks.filter(track => {
    if (track.role === 'main') return MaweDom.overlayToggle.checked;
    if (track.role === 'secondary') return MaweDom.extensionOverlayToggle?.checked;
    return true;
  });
}

function projectHtmlSubtitleCues(segments, previewMain = false) {
  const cues = previewMain ? MaweExportSrt.cleanupPreviewSegments(segments) : MaweExportSrt.cleanupSegments(segments);
  return cues.filter(cue => !cue.disabled && typeof cue.text === 'string' && cue.text.trim());
}

function previewTexts(time) {
  const coversTime = cue => cue.start <= time && time < cue.end;
  return selectTracks('preview').flatMap(track => {
    // Cleanup only narrows a cue's source interval. Project just the candidates
    // during playback, then use the projected boundaries to decide visibility.
    const candidates = track.segments.filter(coversTime);
    return projectHtmlSubtitleCues(candidates, track.role === 'main').filter(coversTime).map(cue => cue.text);
  });
}

async function backgroundImage(style) {
  if (!style.imageName) return null;
  if (style.imageData) {
    const image = new Image();
    image.src = style.imageData;
    try {
      await image.decode();
      if (image.naturalWidth <= 1024 && image.naturalHeight <= 1024) return image;
    } catch (_) { /* The settings still allow replacing the asset. */ }
  }
  throw new Error(MAWE_I18N.t('ui.background.image.missing.or.damaged.import.it.again.or.remove'));
}

export function refreshHtmlSubtitlePreview(time) {
  view?.refresh(time);
  return htmlSubtitleEnabled();
}

function videoSize() {
  const player = MaweCoreState.player;
  return { width: player?.videoWidth || 1920, height: player?.videoHeight || 1080 };
}

export function prepareHtmlSubtitleBurn() {
  AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'all');
  const style = cleanStyle();
  const { videoWidth: width, videoHeight: height } = MaweCoreState.player;
  if (!width || !height) throw new Error(MAWE_I18N.t('ui.wait.for.the.video.to.load.then.retry'));
  if (width > 8192 || height > 8192 || width * height > 36_000_000) {
    throw new Error(MAWE_I18N.t('ui.html.subtitle.canvas.size.is.out.of.range'));
  }
  const cues = selectTracks('export').flatMap(track => projectHtmlSubtitleCues(track.segments));
  const { frames, states } = htmlSubtitleTimeline(cues);
  if (states.length < 2) throw new Error(MAWE_I18N.t('editor.html.noCues'));
  if (states.length > 40000) throw new Error(MAWE_I18N.t('ui.too.many.html.subtitle.layers'));
  return {
    manifest: { width, height, count: frames.length, states },
    async upload(send, signal) {
      const image = await backgroundImage(style);
      const canvas = document.createElement('canvas');
      try {
        await document.fonts.ready;
        for (const [index, texts] of frames.entries()) {
          signal.throwIfAborted();
          drawHtmlSubtitles(canvas, width, height, style, texts, image);
          const png = await htmlSubtitlePng(canvas);
          signal.throwIfAborted();
          await send(index, png);
        }
      } finally {
        canvas.width = canvas.height = 1;
      }
    },
  };
}

async function readStyleImage(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error(MAWE_I18N.t('ui.choose.a.png.jpeg.or.webp.image.under.12.mb'));
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1024 / bitmap.width, 1024 / bitmap.height);
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/png');
    if (data.length > MAX_STYLE_IMAGE_CHARS) throw new Error(MAWE_I18N.t('ui.choose.a.smaller.background.image'));
    return { imageName: file.name.slice(0, 150), imageData: data };
  } finally { bitmap.close(); }
}

export function initHtmlSubtitleStyles() {
  const styles = document.getElementById('html-subtitle-style');
  const controls = styles.querySelector('fieldset');
  const enabled = /** @type {HTMLInputElement} */ (styles.querySelector('input[type=checkbox]'));
  const fields = /** @type {HTMLInputElement[]} */ ([...controls.querySelectorAll('[data-html-style]')]);
  const presets = /** @type {HTMLSelectElement} */ (styles.querySelector('select[name=preset]'));
  const imageInput = /** @type {HTMLInputElement} */ (styles.querySelector('input[type=file]'));
  const imageStatus = styles.querySelector('output');
  const removeImage = /** @type {HTMLButtonElement} */ (styles.querySelector('button[data-remove-image]'));
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('html-subtitle-layer'));
  const pngButton = /** @type {HTMLButtonElement} */ (styles.querySelector('button[data-export-png]'));
  let rawStyle;
  let style = cleanStyle();
  let image = null;
  let imageError = '';
  let lastPaint = '';
  let observedPlayer;
  let lastTime = 0;
  const resize = new ResizeObserver(() => position());
  resize.observe(MaweDom.playerStage);

  function position() {
    if (canvas.hidden) return;
    const player = MaweCoreState.player;
    const element = player.videoWidth ? player : MaweDom.playerStage;
    const rect = measureContainedDisplayRect(MaweDom.playerStage, element, canvas.width, canvas.height);
    if (rect) for (const [key, value] of Object.entries(rect)) canvas.style[key] = `${value}px`;
  }

  function sync() {
    const current = MaweBoot.DATA.preview?.html_style;
    if (rawStyle === current && enabled.checked === style.enabled && controls.disabled === !style.enabled) return;
    rawStyle = current;
    const previous = style;
    style = cleanStyle();
    enabled.checked = style.enabled;
    controls.disabled = !style.enabled;
    for (const input of fields) {
      const value = style[input.dataset.htmlStyle];
      if (input.type === 'checkbox') input.checked = value;
      else input.value = value;
    }
    presets.value = '';
    removeImage.disabled = !style.imageName;
    lastPaint = '';
    if (previous.imageData !== style.imageData || previous.imageName !== style.imageName || (style.imageName && !image)) {
      image = null;
      imageError = '';
      const { imageData, imageName } = style;
      imageStatus.textContent = imageName;
      backgroundImage(style).then(loaded => {
        if (style.imageData !== imageData || style.imageName !== imageName) return;
        image = loaded;
        lastPaint = '';
        refresh(lastTime);
      }).catch(error => {
        if (style.imageData !== imageData || style.imageName !== imageName) return;
        imageError = error.message;
        imageStatus.textContent = imageError;
      });
    }
  }

  function refresh(time) {
    lastTime = time;
    sync();
    const player = style.enabled ? MaweCoreState.player : null;
    if (player !== observedPlayer) {
      if (observedPlayer) resize.unobserve(observedPlayer);
      if (player) resize.observe(player);
      observedPlayer = player;
    }
    MaweDom.playerStage.classList.toggle('html-subtitle-mode', style.enabled);
    canvas.hidden = !player;
    if (canvas.hidden) return;
    const { width, height } = videoSize();
    const texts = previewTexts(time);
    const key = JSON.stringify([width, height, texts]);
    if (lastPaint === key) return;
    lastPaint = key;
    drawHtmlSubtitles(canvas, width, height, style, texts, image);
    canvas.dispatchEvent(new Event('mawe-preview-paint', { bubbles: true }));
    position();
  }
  view = { refresh };

  function apply(patch) {
    const next = normalizeHtmlStyle({ ...cleanStyle(), ...patch });
    MaweHistory.pushPreviewUndo('编辑 HTML 字幕样式', MaweHistory.snapshotPreviewState());
    (MaweBoot.DATA.preview ||= {}).html_style = next;
    if (next.enabled) MaweSettings.updateEditorSettings({ assMode: false });
    MaweState.changes.previewGeometryDirty = true;
    MaweState.markProjectDirty();
    MaweAssManagerWiring.syncAssModeControl();
    MaweViewUpdates.invalidate({ preview: 'refresh', save: true });
  }

  const presetNames = [MAWE_I18N.t('ui.translucent.panel'), MAWE_I18N.t('ui.left.title.card'), MAWE_I18N.t('ui.text.only')];
  HTML_STYLE_PRESETS.forEach((preset, index) => presets.add(new Option(presetNames[index] ?? preset.name, String(index))));
  for (const input of fields) {
    const bounds = HTML_STYLE_RANGES[input.dataset.htmlStyle];
    if (bounds) [input.min, input.max] = bounds.map(String);
    input.addEventListener('change', () => {
      const value = input.type === 'checkbox' ? input.checked : bounds ? input.valueAsNumber : input.value;
      apply({ [input.dataset.htmlStyle]: value });
    });
  }
  enabled.addEventListener('change', () => apply({ enabled: enabled.checked }));
  presets.addEventListener('change', () => {
    if (presets.value) apply(HTML_STYLE_PRESETS[Number(presets.value)]);
  });
  imageInput.addEventListener('change', async () => {
    const [file] = imageInput.files;
    if (!file) return;
    // Loading another project replaces DATA's contents in place.
    const epoch = MaweState.projectEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => !MaweState.projectLoadPending && epoch === MaweState.projectEpoch
      && generation === MaweState.projectLoadGeneration;
    const previousImage = style.imageData;
    imageInput.value = '';
    imageInput.disabled = true;
    try {
      const asset = await readStyleImage(file);
      if (current() && htmlSubtitleEnabled() && style.imageData === previousImage) apply(asset);
    } catch (error) {
      if (current()) MaweHint.flashHint(error.message || String(error), 'warning');
    } finally { imageInput.disabled = false; }
  });
  removeImage.addEventListener('click', () => apply({ imageName: '', imageData: '' }));
  pngButton.addEventListener('click', async () => {
    const snapshot = style;
    const texts = previewTexts(lastTime);
    const { width, height } = videoSize();
    pngButton.disabled = true;
    try {
      if (imageError) throw new Error(imageError);
      const asset = image || await backgroundImage(snapshot);
      const frame = document.createElement('canvas');
      drawHtmlSubtitles(frame, width, height, snapshot, texts, asset);
      const png = await htmlSubtitlePng(frame);
      MaweHost.files.downloadBlob(png, `${MaweBoot.FILENAME_BASE}_html-subtitles.png`);
    } catch (error) { MaweHint.flashHint(error.message || String(error), 'warning'); }
    finally { pngButton.disabled = false; }
  });
  document.fonts.addEventListener('loadingdone', () => {
    lastPaint = '';
    MawePlaybackLoop.refreshSubtitlePreview();
  });
  sync();
}
