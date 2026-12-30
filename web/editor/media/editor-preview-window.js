import { MAWE_I18N } from '../../shared/editor-i18n.js';
// The native host accepts only the named, same-origin preview. Ordinary
// browsers and older hosts keep their player docked, even for a saved layout.
const target = 'mawe-video-preview';

function placement(value) {
  if (!value || !['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(value[key]))) return {};
  const { x, y, width, height } = value;
  if (width <= 0 || height <= 0) return {};
  return { x, y, width, height, maximized: value.maximized === true, alwaysOnTop: value.alwaysOnTop === true };
}

/** @param {import('./waveform/waveform-types.js').WaveformInstance} editor
 * @param {HTMLElement} handle */
export function bindPreviewWindow(editor, handle) {
  if (new URLSearchParams(window.location.search).get('maw-webview') !== '1') return;
  const configure = () => window.pywebview?.api?.configure_video_preview;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'preview-window-detach';
  button.textContent = MAWE_I18N.t('ui.video.preview.detach');
  let bounds = {};
  let child = null;
  let view = null;
  let requested = false;
  let generation = 0;
  const canDetach = () => !editor.settings.hiddenModules.includes('player') && editor.settings.hiddenModules.length < 3;
  const syncButton = () => { button.disabled = requested || !canDetach(); };
  function refresh() {
    editor.applyLayout();
    editor.scheduleRender();
  }
  function dock() {
    ++generation;
    requested = false;
    const opened = child;
    child = null;
    view?.dispose();
    view = null;
    if (opened && !opened.closed) opened.close();
    if (opened) refresh();
    syncButton();
  }
  function fail() {
    dock();
    editor.setStatus(MAWE_I18N.t('ui.video.preview.failed'), 'error');
  }
  async function detach(atCursor = false) {
    if (!canDetach() || !configure()) return;
    requested = true;
    syncButton();
    const token = ++generation;
    try {
      const ready = await configure()({ ...bounds, alwaysOnTop: !!bounds.alwaysOnTop, atCursor });
      if (token !== generation) return;
      if (!ready || !canDetach()) return fail();
      if (view && !child.closed) return;
      if (!child || child.closed) child = window.open('about:blank#' + target, target);
      if (!child) return fail();
      // WebView2 may defer binding the WinForms child while creating its
      // controller. Never hide the original before its replacement is ready.
      const deadline = performance.now() + 8000;
      while (!child.closed && (!child.document.body || child.document.readyState !== 'complete'
          || child.location.hash !== '#' + target)) {
        if (performance.now() > deadline) return fail();
        await new Promise(resolve => setTimeout(resolve, 30));
        if (token !== generation) return;
      }
      if (child.closed || !canDetach()) return dock();
      view = mountPreview(child, editor, dock, async () => {
        const next = !bounds.alwaysOnTop;
        if (await configure()?.({ alwaysOnTop: next }) && view) {
          bounds.alwaysOnTop = next;
          view?.pin(next);
        }
      });
      view.pin(!!bounds.alwaysOnTop);
      refresh();
    } catch {
      if (token === generation) fail();
    }
  }
  function enable() {
    if (!configure() || button.isConnected) return;
    handle.append(button);
    syncButton();
    if (requested) void detach();
  }
  window.addEventListener('pywebviewready', enable, { once: true });
  enable();
  window.addEventListener(target + '-state', event => {
    if (!requested) return;
    const state = /** @type {CustomEvent} */ (event).detail;
    if (state?.closed) return dock();
    if (state?.width && state.height) {
      bounds = placement(state);
      view?.pin(!!bounds.alwaysOnTop);
    }
  });
  window.addEventListener('pagehide', dock, { once: true });
  button.addEventListener('click', () => void detach());
  handle.addEventListener('dragend', event => {
    if (!configure() || !editor.isCustomLayout() || editor.layoutDragSource !== 'player') return;
    if (!canDetach()) return;
    if (event.clientX < 0 || event.clientY < 0 || event.clientX >= innerWidth || event.clientY >= innerHeight) {
      void detach(true);
    }
  });
  return {
    get active() { return !!view; },
    syncButton,
    snapshot: () => ({ ...bounds, detached: requested }),
    restore(value) {
      bounds = placement(value);
      if (!canDetach() || value?.detached !== true) return dock();
      requested = true;
      if (configure()) void detach();
    },
  };
}

// One decoder, one audio clock. Render the primary player's current frame
// directly into the second window. Overlay elements share the same CSS and
// dimensions as the source, including letterboxing, ASS and HTML canvases.
function mountPreview(child, editor, dock, togglePin) {
  const doc = child.document;
  const wrap = editor.playerWrap;
  const stage = wrap.querySelector('.player-stage');
  const sourceSeek = /** @type {HTMLInputElement} */ (document.getElementById('media-seek'));
  const sourcePlay = /** @type {HTMLButtonElement} */ (document.getElementById('media-play-toggle'));
  const sourceClock = document.getElementById('media-current-time');
  for (const style of document.head.querySelectorAll('style')) doc.head.append(style.cloneNode(true));
  const toolbar = doc.createElement('div');
  toolbar.className = 'media-controls';
  const player = doc.createElement('div');
  player.className = 'player-wrap';
  const preview = doc.createElement('div');
  const frame = doc.createElement('canvas');
  const context = frame.getContext('2d', { alpha: false });
  frame.className = 'preview-window-frame';
  preview.append(frame);
  player.append(preview, toolbar);
  doc.body.className = 'preview-window';
  doc.body.replaceChildren(player);
  const play = /** @type {HTMLButtonElement} */ (sourcePlay.cloneNode(true));
  const seek = /** @type {HTMLInputElement} */ (sourceSeek.cloneNode(true));
  const clock = doc.createElement('span');
  clock.className = 'media-clock';
  const pin = doc.createElement('button');
  const back = doc.createElement('button');
  toolbar.append(play, clock, seek, pin, back);
  const syncTheme = () => {
    const root = document.documentElement;
    doc.title = MAWE_I18N.t('ui.video.preview') + ' · MAWE';
    doc.documentElement.lang = root.lang;
    doc.documentElement.dataset.theme = root.dataset.theme;
    doc.documentElement.dataset.accent = root.dataset.accent;
    pin.textContent = MAWE_I18N.t('ui.video.preview.pin');
    back.textContent = '↙ ' + MAWE_I18N.t('ui.video.preview.return');
  };
  syncTheme();
  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-theme', 'data-accent'] });
  back.addEventListener('click', dock);
  pin.addEventListener('click', togglePin);
  play.addEventListener('click', () => sourcePlay.click());
  preview.addEventListener('click', () => sourcePlay.click());
  seek.addEventListener('input', () => {
    sourceSeek.value = seek.value;
    sourceSeek.dispatchEvent(new Event('input', { bubbles: true }));
  });
  doc.addEventListener('keydown', event => {
    if (event.code === 'Space' && event.target === doc.body) {
      event.preventDefault();
      sourcePlay.click();
    }
  });
  const size = new ResizeObserver(() => {
    const { width, height } = preview.getBoundingClientRect();
    if (!width || !height) return;
    editor.workspace.style.setProperty('--preview-window-width', width + 'px');
    editor.workspace.style.setProperty('--preview-window-height', height + 'px');
  });
  size.observe(preview);
  let dirty = true;
  let canvasDirty = true;
  const invalidateCanvas = () => { canvasDirty = true; };
  stage.addEventListener('mawe-preview-paint', invalidateCanvas);
  const observer = new MutationObserver(records => {
    if (records.some(record => record.type !== 'attributes'
        || record.oldValue !== /** @type {Element} */ (record.target).getAttribute(record.attributeName))) dirty = true;
  });
  observer.observe(stage, { subtree: true, attributes: true, attributeOldValue: true, childList: true, characterData: true });
  observer.observe(wrap, { attributes: true, attributeOldValue: true, attributeFilter: ['class'] });
  function copyLayers() {
    dirty = false;
    player.classList.toggle('empty-state', wrap.classList.contains('empty-state'));
    preview.className = stage.className;
    const layers = [...stage.children].filter(el => !(el instanceof HTMLMediaElement));
    preview.replaceChildren(frame, ...layers.map(layer => layer.cloneNode(true)));
    canvasDirty = true;
  }
  function copyCanvas() {
    canvasDirty = false;
    const canvases = preview.querySelectorAll('canvas:not(.preview-window-frame)');
    stage.querySelectorAll('canvas').forEach((canvas, i) => {
      if (!canvas.hidden && canvas.width && canvas.height) {
        const layer = canvases[i].getContext('2d');
        layer.globalCompositeOperation = 'copy';
        layer.drawImage(canvas, 0, 0);
      }
    });
  }
  let video;
  let callback;
  let raf;
  let paintedTime = -1;
  const clear = () => context.clearRect(0, 0, frame.width, frame.height);
  const draw = () => {
    if (!video?.videoWidth || video.readyState < 2) return;
    if (frame.width !== video.videoWidth) frame.width = video.videoWidth;
    if (frame.height !== video.videoHeight) frame.height = video.videoHeight;
    context.drawImage(video, 0, 0);
    paintedTime = video.currentTime;
  };
  function nextFrame() {
    draw();
    callback = video.requestVideoFrameCallback(nextFrame);
  }
  function unbind() {
    if (callback != null) video.cancelVideoFrameCallback(callback);
    callback = null;
    video?.removeEventListener('seeked', draw);
    video?.removeEventListener('loadeddata', draw);
    video?.removeEventListener('emptied', clear);
  }
  function update() {
    if (child.closed) return dock();
    if (dirty) copyLayers();
    if (canvasDirty) copyCanvas();
    const current = editor.player instanceof HTMLVideoElement ? editor.player : null;
    if (video !== current) {
      unbind();
      video = current;
      frame.hidden = !video;
      if (video) {
        clear();
        draw();
        video.addEventListener('seeked', draw);
        video.addEventListener('loadeddata', draw);
        video.addEventListener('emptied', clear);
        callback = video.requestVideoFrameCallback?.(nextFrame);
      }
    }
    if (video && callback == null && paintedTime !== video.currentTime) draw();
    if (seek.max !== sourceSeek.max) seek.max = sourceSeek.max;
    if (seek.value !== sourceSeek.value) seek.value = sourceSeek.value;
    if (seek.disabled !== sourceSeek.disabled) seek.disabled = sourceSeek.disabled;
    if (play.disabled !== sourcePlay.disabled) play.disabled = sourcePlay.disabled;
    if (play.textContent !== sourcePlay.textContent || play.title !== sourcePlay.title) {
      play.textContent = sourcePlay.textContent;
      play.title = sourcePlay.title;
      play.setAttribute('aria-label', sourcePlay.getAttribute('aria-label'));
    }
    const time = sourceClock.textContent;
    if (clock.textContent !== time) clock.textContent = time;
    raf = child.requestAnimationFrame(update);
  }
  update();
  const check = setInterval(() => { if (child.closed) dock(); }, 400);
  return {
    pin: enabled => pin.setAttribute('aria-pressed', String(enabled)),
    dispose() {
      observer.disconnect();
      stage.removeEventListener('mawe-preview-paint', invalidateCanvas);
      themeObserver.disconnect();
      size.disconnect();
      unbind();
      clearInterval(check);
      if (!child.closed) child.cancelAnimationFrame(raf);
      editor.workspace.style.removeProperty('--preview-window-width');
      editor.workspace.style.removeProperty('--preview-window-height');
    },
  };
}
