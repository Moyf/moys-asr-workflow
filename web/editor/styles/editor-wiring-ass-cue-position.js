import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHint } from '../ui/editor-hint.js';
import { assCueScope, editAssCues, getCurrentCuePanelTarget, commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweExportSrt } from '../io/editor-export-srt.js';
import { MaweGapPlayback } from '../media/editor-gap-playback.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweAssCanvas } from './editor-wiring-ass-canvas.js';
import { MaweAssPreview } from './editor-wiring-ass-preview.js';
import { selectOverlayCueRow } from '../cues/editor-overlay-cue-selection.js';
export let MaweAssCuePosition;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export function initWiringAssCuePositionModule() {
  // Per-cue ASS positioning and scaling for every subtitle track.
  const global = typeof window !== 'undefined' ? window : globalThis;
  const panel = document.getElementById('ass-cue-position');
  const scaleControls = document.getElementById('ass-cue-scale-controls');
  const positionControls = document.getElementById('ass-cue-coordinate-controls');
  const scaleInput = /** @type {HTMLInputElement} */ (document.getElementById('ass-cue-scale'));
  const xInput = /** @type {HTMLInputElement} */ (document.getElementById('ass-cue-x'));
  const yInput = /** @type {HTMLInputElement} */ (document.getElementById('ass-cue-y'));
  const boxes = new Map();
  const handles = new Map();
  const idleAnchors = new WeakMap();
  let drag = null;
  let selectGesture = null;
  const SELECT_DRAG_THRESHOLD_PX = 5;
  let scaleDrag = null;
  let scaleWheel = null;
  const target = () => {
    const current = getCurrentCuePanelTarget();
    return ['main', 'extension', 'overlay'].includes(current?.kind) ? current : null;
  };
  const trackSegments = kind => kind === 'overlay'
    ? (AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments || [])
    : kind === 'extension' ? (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
      : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
  // 同一 id 命中两条轨在正常工程里不可能（main-/overlay- 前缀），仍按当前
  // 面板目标轨优先，避免异常数据时拖错轨。
  function locateSegment(id) {
    const preferred = target()?.kind;
    for (const kind of [preferred, 'main', 'extension', 'overlay'].filter((value, index, all) => value && all.indexOf(value) === index)) {
      const segments = trackSegments(kind);
      const index = segments.findIndex(segment => segment?.id === id);
      if (index >= 0) return { kind, index, segment: segments[index] };
    }
    return null;
  }
  const trackLabel = kind => kind === 'overlay' ? MAWE_I18N.t('editor.wave.overlay') : kind === 'extension' ? MAWE_I18N.t('editor.wave.secondary') : MAWE_I18N.t('editor.tracks.primary');
  const enabled = () => MaweSettings.EDITOR_SETTINGS.assMode === true;
  const roundPosition = value => Math.floor(Number(value) + 0.5);
  const roundScale = value => Number(Number(value).toFixed(2));
  const clampScale = value => Math.min(5, Math.max(0.1, value));
  const currentScale = segment => segment.assOverride?.scale || 1;
  function singleSelected(id) {
    const current = target();
    const selected = MaweState.selection.indices(current?.kind || 'main');
    return selected.size === 1 && current?.segment.id === id;
  }
  function recordFor(segment, kind = target()?.kind || 'main') {
    return MaweAssCanvas.lastRender?.tracks.find(item => item.role === kind && item.cueId === segment.id && !item.skipped);
  }
  function anchorFor(segment, batch = null) {
    if (segment.assOverride?.pos) return { ...segment.assOverride.pos };
    const record = recordFor(segment);
    if (record) return { ...(record.positionAnchor || record.anchor) };
    // A selected cue need not be on screen. Obtain its automatic anchor from
    // the same export plan, without changing the playback cursor or data.
    let plan = batch?.plan || MaweAssPreview.stackPlan;
    const cached = idleAnchors.get(segment);
    if (plan && cached?.plan === plan) return { ...cached.anchor };
    if (!plan) {
      try {
        MaweExportSrt.buildAss({ preview: true, allowAssPlanDiagnostics: true, onAssPlan: value => { plan = value; } });
      } catch (error) {
        if (!batch) throw error;
        return null;
      }
    }
    const role = batch?.kind || target()?.kind;
    const matches = item => item.role === role && item.segment.id === segment.id;
    // Resolve all automatic anchors against the same *pre-edit* layout.
    // Don't rebuild/search the complete export plan once per offscreen cue.
    if (batch && !batch.slices) {
      batch.plan = plan;
      batch.slices = new Map();
      for (const slice of plan?.slices || []) for (const item of slice.items) {
        if (item.role === batch.kind && !batch.slices.has(item.segment.id)) batch.slices.set(item.segment.id, slice);
      }
    }
    const slice = batch ? batch.slices.get(segment.id) : plan?.slices.find(slice => slice.items.some(matches));
    const item = slice && AsrEditorUtils.assStackFrame(plan, slice.start + Math.min(10, (slice.end - slice.start) / 2)).items
      .find(matches);
    if (batch && !item) return null;
    const resolution = MaweExportSrt.currentAssVideoResolution() || { width: 1920, height: 1080 };
    const style = item?.style || AsrEditorUtils.ASS_DEFAULT_ASS_STYLE;
    const anchor = item?.anchor || AsrEditorUtils.assCanvasAnchorPoint({
      alignment: style.alignment,
      margins: { left: style.marginL, right: style.marginR, vertical: style.marginV },
      playResX: resolution.width, playResY: resolution.height,
      move: item?.legacy && plan?.profile.animations.move.enabled
        ? (() => { const state = AsrEditorUtils.assPreviewAnimationState(plan.profile, slice.start - item.start, item.end - item.start);
          return { x: state.moveX, y: state.moveY }; })() : null,
    });
    idleAnchors.set(segment, { plan, anchor });
    return { ...anchor };
  }
  function write(segment, value) {
    const override = AsrEditorUtils.normalizeAssOverride(value);
    if (override) segment.assOverride = override;
    else delete segment.assOverride;
    segment._dirty = true;
  }
  function writeScale(segment, value) {
    const override = { ...segment.assOverride };
    delete override.scale;
    const scale = roundScale(clampScale(value));
    if (scale !== 1) override.scale = scale;
    write(segment, override);
  }
  function finishScaleWheel(cancel = false) {
    if (!scaleWheel) return;
    const previous = scaleWheel;
    scaleWheel = null;
    global.clearTimeout(previous.timer);
    if (cancel) previous.command.cancel();
    else previous.command.commit({ preview: 'refresh' });
    MawePlaybackLoop.refreshSubtitlePreview();
    sync();
  }
  function edit(label, property, nextOverride, needsAnchor = false) {
    const current = target();
    if (!enabled() || !current || drag || scaleDrag) return;
    if (scaleWheel) finishScaleWheel();
    commitCuePanelEdit();
    let scope = assCueScope();
    const anchors = new Map();
    if (needsAnchor && scope.batch) {
      const layout = { kind: current.kind };
      for (const segment of scope.segments) {
        // The ASS plan omits blank text on every track. Do not ask it for a
        // position for such a cue unless it already has explicit coordinates.
        if (!segment.assOverride?.pos && !String(segment.text ?? '').trim()) continue;
        const anchor = anchorFor(segment, layout);
        if (!anchor) {
          MaweHint.flashHint(MAWE_I18N.t('ui.ass.preview.retry'), 'warning');
          sync();
          return;
        }
        anchors.set(segment, anchor);
      }
      const skipped = scope.segments.length - anchors.size;
      if (skipped) {
        if (!anchors.size) {
          MaweHint.flashHint(MAWE_I18N.t('ui.ass.position.none'), 'warning');
          syncValues(scope.segments, true);
          return;
        }
        scope = { ...scope, segments: [...anchors.keys()], skipped: scope.skipped + skipped };
      }
    }
    editAssCues(label, property, segment => {
      const previous = segment.assOverride || {};
      const next = AsrEditorUtils.normalizeAssOverride(nextOverride(previous, segment, anchors.get(segment))) || {};
      if (previous.scale === next.scale && previous.pos?.x === next.pos?.x && previous.pos?.y === next.pos?.y) return false;
      write(segment, next);
      return true;
    }, { preview: 'refresh' }, scope);
    sync();
  }
  function editPosition(label, position) {
    edit(label, '位置', (previous, segment, anchor) => ({
      ...previous, pos: position(anchor || anchorFor(segment)),
    }), true);
  }
  function nudge(dx, dy, element) {
    const batch = assCueScope().batch;
    if (batch && element.classList.contains('ass-cue-drag-target')) return;
    editPosition('微调 ASS 字幕位置', anchor => {
      if ((!batch || dx) && element === xInput && Number.isFinite(xInput.valueAsNumber)) anchor.x = roundPosition(xInput.valueAsNumber);
      if ((!batch || dy) && element === yInput && Number.isFinite(yInput.valueAsNumber)) anchor.y = roundPosition(yInput.valueAsNumber);
      return { x: dx ? roundPosition(anchor.x + dx) : anchor.x, y: dy ? roundPosition(anchor.y + dy) : anchor.y };
    });
    syncValues(assCueScope().segments, true);
  }
  function point(event, rect = null) {
    const bounds = rect || drag?.rect || scaleDrag?.rect || MaweDom.overlayEl.getBoundingClientRect();
    const frame = MaweAssCanvas.lastRender;
    return { x: (event.clientX - bounds.left) * frame.playResX / bounds.width,
      y: (event.clientY - bounds.top) * frame.playResY / bounds.height };
  }
  function finish(cancel = false) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    previous.box.classList.remove('dragging');
    if (previous.box.hasPointerCapture(previous.pointerId)) previous.box.releasePointerCapture(previous.pointerId);
    if (cancel) previous.command?.cancel();
    else previous.command?.commit({ preview: 'refresh' });
    MawePlaybackLoop.refreshSubtitlePreview();
    sync();
  }
  function finishScaleDrag(cancel = false) {
    if (!scaleDrag) return;
    const previous = scaleDrag;
    scaleDrag = null;
    previous.handle.classList.remove('dragging');
    if (previous.handle.hasPointerCapture(previous.pointerId)) previous.handle.releasePointerCapture(previous.pointerId);
    if (cancel) previous.command?.cancel();
    else previous.command?.commit({ preview: 'refresh' });
    MawePlaybackLoop.refreshSubtitlePreview();
    sync();
  }
  function previewCueVisible(box, segment, kind) {
    const overlay = MaweDom.overlayEl;
    const record = recordFor(segment, kind);
    return enabled() && MaweDom.overlayToggle.checked && overlay.dataset.assMode === 'true'
      && !overlay.classList.contains('hidden') && box.isConnected && !box.hidden
      && record?.opacity > 0 && Boolean(record.bounds) && box.getClientRects().length > 0;
  }

  function trackSelectMovement(event) {
    if (!event.isTrusted || event.pointerId !== selectGesture?.pointerId) return;
    const dx = event.clientX - selectGesture.x, dy = event.clientY - selectGesture.y;
    if (Math.hypot(dx, dy) >= SELECT_DRAG_THRESHOLD_PX) selectGesture.moved = true;
  }

  function finishSelectGesture(event) {
    if (event.pointerId !== selectGesture?.pointerId) return;
    if (event.type === 'pointerup') trackSelectMovement(event);
    const previous = selectGesture;
    selectGesture = null;
    if (!event.isTrusted || event.type !== 'pointerup' || !previous.moved) return;
    const current = target();
    if (current?.segment !== previous.segment || current.kind !== previous.kind
        || !previewCueVisible(previous.box, previous.segment, previous.kind)) return;
    MaweHint.flashContextHintOnce('ass-preview-select-drag',
      MAWE_I18N.t('ui.ass.drag.hint'));
  }

  function start(event, id, box) {
    if (!enabled() || event.button !== 0 || drag || scaleDrag) return;
    if (scaleWheel) finishScaleWheel();
    selectGesture = null;
    const located = locateSegment(id);
    if (!located) return;
    commitCuePanelEdit();
    MaweGapPlayback?.cancelPendingPlayback();
    MaweCoreState.player?.pause();
    // The first gesture only selects. A second gesture can move the cue.
    if (currentTargetId() !== id) {
      const kind = located.kind;
      const wasUnselected = !MaweState.selection.indices(kind).has(located.index);
      const shouldTrack = event.isTrusted && wasUnselected
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
        && previewCueVisible(box, located.segment, kind);
      if (located.kind === 'overlay') selectOverlayCueRow(located.index);
      else if (located.kind === 'extension') MaweSelection.selectOnlyExtension(located.index, MaweMultiSubtitleCore.getActiveExtensionTrack());
      else MaweSelection.selectOnly(located.index);
      if (shouldTrack && target()?.segment === located.segment && target()?.kind === kind) {
        selectGesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
          segment: located.segment, kind, box, moved: false };
      }
      event.preventDefault(); event.stopPropagation();
      return;
    }
    const segment = located.segment;
    const record = recordFor(segment, located.kind);
    if (!record) return;
    event.preventDefault(); event.stopPropagation();
    box.focus({ preventScroll: true });
    drag = { segment, id, kind: located.kind, box, pointerId: event.pointerId, start: point(event), anchor: { ...(record.positionAnchor || record.anchor) },
      original: AsrEditorUtils.normalizeAssOverride(segment.assOverride),
      rect: MaweDom.overlayEl.getBoundingClientRect(), command: null };
    box.setPointerCapture(event.pointerId);
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const here = point(event);
    const dx = here.x - drag.start.x, dy = here.y - drag.start.y;
    if (Math.abs(dx) < 0.00005 && Math.abs(dy) < 0.00005) {
      if (drag.original) drag.segment.assOverride = AsrEditorUtils.normalizeAssOverride(drag.original);
      else delete drag.segment.assOverride;
    } else {
      if (!drag.command) drag.command = MaweCommands.begin('拖动 ASS 字幕位置');
      drag.box.classList.add('dragging');
      write(drag.segment, { ...drag.original, pos: { x: roundPosition(drag.anchor.x + dx), y: roundPosition(drag.anchor.y + dy) } });
    }
    MawePlaybackLoop.refreshSubtitlePreview();
    event.preventDefault(); event.stopPropagation();
  }
  function startScale(event, id, handle) {
    if (!enabled() || event.button !== 0 || drag || scaleDrag || !singleSelected(id)) return;
    if (scaleWheel) finishScaleWheel();
    const located = locateSegment(id);
    const segment = located?.segment;
    const record = segment && recordFor(segment, located.kind);
    if (!segment || !record?.bounds) return;
    commitCuePanelEdit();
    MaweGapPlayback?.cancelPendingPlayback();
    MaweCoreState.player?.pause();
    event.preventDefault(); event.stopPropagation();
    handle.focus({ preventScroll: true });
    const bounds = record.bounds;
    const start = point(event);
    const initialShake = record.shakeOffset || { x: 0, y: 0 };
    const stableStart = { x: start.x - initialShake.x, y: start.y - initialShake.y };
    const center = { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
    let dx = stableStart.x - center.x, dy = stableStart.y - center.y;
    let length = Math.hypot(dx, dy);
    if (length < 0.001) {
      const corner = handle.dataset.corner;
      dx = corner.includes('w') ? -1 : 1; dy = corner.includes('n') ? -1 : 1; length = Math.SQRT2;
    }
    scaleDrag = { segment, id, kind: located.kind, handle, pointerId: event.pointerId, rect: MaweDom.overlayEl.getBoundingClientRect(),
      start: stableStart, direction: { x: dx / length, y: dy / length },
      sensitivity: Math.max(24, Math.hypot(bounds.right - bounds.left, bounds.bottom - bounds.top) / 2),
      initialScale: currentScale(segment), original: AsrEditorUtils.normalizeAssOverride(segment.assOverride), command: null };
    handle.setPointerCapture(event.pointerId);
  }
  function moveScale(event) {
    if (!scaleDrag || event.pointerId !== scaleDrag.pointerId) return;
    const here = point(event);
    const currentRecord = recordFor(scaleDrag.segment);
    const shake = currentRecord?.shakeOffset || { x: 0, y: 0 };
    const stable = { x: here.x - shake.x, y: here.y - shake.y };
    const delta = (stable.x - scaleDrag.start.x) * scaleDrag.direction.x
      + (stable.y - scaleDrag.start.y) * scaleDrag.direction.y;
    const scale = roundScale(clampScale(scaleDrag.initialScale * (1 + delta / scaleDrag.sensitivity)));
    if (scale !== currentScale(scaleDrag.segment)) {
      if (!scaleDrag.command) scaleDrag.command = MaweCommands.begin('调整 ASS 字幕大小');
      scaleDrag.handle.classList.add('dragging');
      writeScale(scaleDrag.segment, scale);
      MawePlaybackLoop.refreshSubtitlePreview();
    }
    event.preventDefault(); event.stopPropagation();
  }
  function wheelScale(event) {
    if (!enabled() || drag || scaleDrag || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const current = target();
    if (!current || !singleSelected(current.segment.id)) return;
    const overlay = MaweDom.overlayEl;
    const record = recordFor(current.segment);
    if (overlay.dataset.assMode !== 'true'
        || overlay.classList.contains('hidden') || !record || !(record.opacity > 0)) return;
    const rect = overlay.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) return;
    const blocked = event.target?.closest?.('input,textarea,select,button:not(.ass-cue-drag-target):not(.ass-cue-scale-handle),[contenteditable="true"]');
    if (blocked) return;
    const delta = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? rect.height : 1);
    if (!Number.isFinite(delta) || delta === 0) return;
    const currentValue = currentScale(current.segment);
    const change = Math.max(0.01, Math.abs(delta) * 0.0005);
    const next = roundScale(clampScale(currentValue + (delta < 0 ? change : -change)));
    if (next === currentValue) return;
    event.preventDefault();
    if (scaleWheel && scaleWheel.segment !== current.segment) finishScaleWheel();
    if (!scaleWheel) scaleWheel = { segment: current.segment, command: MaweCommands.begin('滚轮调整 ASS 字幕大小'), timer: null };
    writeScale(current.segment, next);
    MawePlaybackLoop.refreshSubtitlePreview();
    global.clearTimeout(scaleWheel.timer);
    scaleWheel.timer = global.setTimeout(() => finishScaleWheel(), 240);
  }
  function syncValues(segments, force = false) {
    const set = (input, read, fallback, display = value => value) => {
      if (!force && document.activeElement === input) return;
      const value = segments.length ? read(segments[0]) : null;
      const mixed = segments.some(segment => read(segment) !== value);
      input.value = mixed || value == null ? '' : String(display(value));
      input.placeholder = mixed ? '—' : fallback;
      input.disabled = !segments.length;
      input.setCustomValidity('');
    };
    const coordinate = axis => segment => segment.assOverride?.pos?.[axis] ?? null;
    set(xInput, coordinate('x'), MAWE_I18N.t('editor.wave.auto'), roundPosition);
    set(yInput, coordinate('y'), MAWE_I18N.t('editor.wave.auto'), roundPosition);
    set(scaleInput, segment => currentScale(segment).toFixed(2), '');
    /** @type {HTMLButtonElement} */ (document.getElementById('ass-cue-reset')).disabled = !segments.some(segment => segment.assOverride?.pos);
    /** @type {HTMLButtonElement} */ (document.getElementById('ass-cue-scale-reset')).disabled = !segments.some(segment => segment.assOverride?.scale);
  }
  function syncInspector(current) {
    const override = current?.segment.assOverride;
    const { segments, batch } = assCueScope();
    const showScale = batch || current.kind === 'overlay' || Boolean(override?.scale);
    panel.hidden = !override?.pos && !showScale;
    panel.setAttribute('aria-label', current.kind === 'overlay' ? MAWE_I18N.t('ui.ass.position.overlay')
      : current.kind === 'extension' ? MAWE_I18N.t('ui.ass.position.secondary') : MAWE_I18N.t('ui.main.ass.cue.positioning'));
    positionControls.hidden = !batch && !override?.pos;
    scaleControls.hidden = !showScale;
    if (!panel.hidden) syncValues(segments);
  }
  function sync({ frameOnly = false } = {}) {
    const current = target();
    if (scaleWheel && (!enabled() || scaleWheel.segment !== current?.segment)) finishScaleWheel();
    if (drag && (!enabled() || !trackSegments(drag.kind).includes(drag.segment))) finish(true);
    if (scaleDrag && (!enabled() || !trackSegments(scaleDrag.kind).includes(scaleDrag.segment))) finishScaleDrag(true);
    if (selectGesture && (current?.segment !== selectGesture.segment
        || !previewCueVisible(selectGesture.box, selectGesture.segment, selectGesture.kind))) selectGesture = null;
    // A playback frame changes the boxes, not the selected set. Don't scan
    // a large multi-selection on each frame. Edits and panel renders sync both.
    if (!enabled() || !current) panel.hidden = true;
    else if (!frameOnly || panel.hidden || drag || scaleDrag || scaleWheel) syncInspector(current);
    const frame = MaweAssCanvas.lastRender;
    const visible = new Set();
    if (enabled()) for (const [layerIndex, record] of (frame?.tracks || []).entries()) {
      if (!['main', 'extension', 'overlay'].includes(record.role) || record.skipped || !record.bounds) continue;
      const kind = record.role;
      const id = record.cueId;
      const key = `${kind}:${id}`;
      visible.add(key);
      let box = boxes.get(key);
      if (!box) {
        box = document.createElement('button'); box.type = 'button'; box.className = 'ass-cue-drag-target';
        box.dataset.cueId = String(id);
        box.dataset.trackKind = kind;
        box.setAttribute('aria-label', MAWE_I18N.t('editor.ass.select', trackLabel(kind)));
        box.addEventListener('pointerdown', event => start(event, id, box));
        box.addEventListener('pointermove', move);
        box.addEventListener('pointerup', event => { if (event.pointerId === drag?.pointerId) { move(event); finish(); } });
        box.addEventListener('pointercancel', () => finish(true));
        box.addEventListener('lostpointercapture', () => { if (drag?.box === box) finish(true); });
        boxes.set(key, box); MaweDom.overlayEl.append(box);
      }
      box.hidden = false;
      const selected = current?.segment.id === id && current?.kind === kind;
      box.classList.toggle('selected', selected);
      const bounds = record.bounds;
      // Hit targets follow the same bottom-to-top order as the Canvas records.
      Object.assign(box.style, { zIndex: String(8 + layerIndex), left: `${bounds.left / frame.playResX * 100}%`, top: `${bounds.top / frame.playResY * 100}%`,
        width: `${(bounds.right - bounds.left) / frame.playResX * 100}%`, height: `${(bounds.bottom - bounds.top) / frame.playResY * 100}%` });
      let cueHandles = handles.get(key);
      if (!cueHandles) {
        cueHandles = ['nw', 'ne', 'sw', 'se'].map(corner => {
          const handle = document.createElement('button');
          handle.type = 'button'; handle.className = `ass-cue-scale-handle ass-cue-scale-handle--${corner}`;
          handle.dataset.corner = corner;
          handle.dataset.cueId = String(id);
          handle.dataset.trackKind = kind;
          const cornerLabel = {
            nw: MAWE_I18N.t('editor.ass.nw'), ne: MAWE_I18N.t('editor.ass.ne'),
            sw: MAWE_I18N.t('editor.ass.sw'), se: MAWE_I18N.t('editor.ass.se'),
          }[corner];
          handle.setAttribute('aria-label', MAWE_I18N.t('editor.ass.resize', trackLabel(kind), cornerLabel));
          handle.addEventListener('pointerdown', event => startScale(event, id, handle));
          handle.addEventListener('pointermove', moveScale);
          handle.addEventListener('pointerup', event => { if (event.pointerId === scaleDrag?.pointerId) { moveScale(event); finishScaleDrag(); } });
          handle.addEventListener('pointercancel', () => finishScaleDrag(true));
          handle.addEventListener('lostpointercapture', () => { if (scaleDrag?.handle === handle) finishScaleDrag(true); });
          MaweDom.overlayEl.append(handle);
          return handle;
        });
        handles.set(key, cueHandles);
      }
      const canScale = singleSelected(id);
      for (const handle of cueHandles) {
        const corner = handle.dataset.corner;
        handle.hidden = !canScale;
        handle.classList.toggle('dragging', scaleDrag?.handle === handle);
        Object.assign(handle.style, {
          zIndex: String(8 + frame.tracks.length),
          left: `${(corner.includes('w') ? bounds.left : bounds.right) / frame.playResX * 100}%`,
          top: `${(corner.includes('n') ? bounds.top : bounds.bottom) / frame.playResY * 100}%`,
        });
      }
    }
    for (const [key, box] of boxes) if (!visible.has(key) && drag?.box !== box) {
      box.remove(); boxes.delete(key);
      for (const handle of handles.get(key) || []) handle.remove();
      handles.delete(key);
    }
  }
  /** @type {Array<[HTMLInputElement, 'x' | 'y']>} */
  const axisInputs = [[xInput, 'x'], [yInput, 'y']];
  for (const [input, axis] of axisInputs) input.addEventListener('change', () => {
    const rawValue = input.valueAsNumber;
    if (!Number.isFinite(rawValue)) { input.setCustomValidity('请输入有限坐标'); input.reportValidity(); return; }
    input.setCustomValidity('');
    const value = roundPosition(rawValue);
    input.value = String(value);
    editPosition('设置 ASS 字幕位置', anchor => ({ ...anchor, [axis]: value }));
  });
  scaleInput.addEventListener('change', () => {
    const value = scaleInput.valueAsNumber;
    if (!Number.isFinite(value) || value < 0.1 || value > 5) {
      scaleInput.setCustomValidity('缩放倍率须在 0.10 到 5.00 之间'); scaleInput.reportValidity(); return;
    }
    scaleInput.setCustomValidity('');
    const rounded = roundScale(value);
    scaleInput.value = rounded.toFixed(2);
    edit('设置 ASS 字幕大小', '大小', previous => ({ ...previous, scale: rounded }));
  });
  document.getElementById('ass-cue-reset').addEventListener('click', () =>
    edit('重置 ASS 字幕定位', '位置', ({ pos, ...other }) => other));
  document.getElementById('ass-cue-scale-reset').addEventListener('click', () =>
    edit('重置 ASS 字幕大小', '大小', ({ scale, ...other }) => other));
  // Only the preview can consume this gesture. A non-passive document
  // listener makes unrelated subtitle-list scrolling wait for the main thread.
  MaweDom.playerStage.addEventListener('wheel', wheelScale, { capture: true, passive: false });
  // One pointer gesture owns one snapshot. Keyboard navigation cannot publish
  // a second edit while the pointer is held; Escape and focus loss cancel it.
  global.addEventListener('pointermove', trackSelectMovement, true);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    global.addEventListener(type, finishSelectGesture, true);
  }
  global.addEventListener('keydown', event => {
    if (event.key === 'Escape') selectGesture = null;
    if (MaweShortcuts.isModalOpen()) return;
    const active = drag || scaleDrag;
    if (active) {
      event.preventDefault(); event.stopImmediatePropagation();
      const effective = MaweShortcuts.resolveEvent(event);
      if (effective.key === 'Escape') { if (drag) finish(true); else finishScaleDrag(true); }
      else if ((effective.ctrlKey || effective.metaKey) && !effective.altKey) {
        const key = effective.key.toLowerCase();
        if (key === 'z') {
          if (effective.shiftKey) MaweHistory.performRedo();
          else MaweHistory.performUndo();
        } else if (key === 'y' && !effective.shiftKey) MaweHistory.performRedo();
      }
      return;
    }
    if (scaleWheel && event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); finishScaleWheel(true); return;
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (!enabled() || event.ctrlKey || event.metaKey || event.altKey || event.target === scaleInput) return;
    const element = /** @type {Element} */ (event.target);
    if (!element?.closest?.('#ass-cue-position, .ass-cue-drag-target')) return;
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!delta) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (element.classList.contains('ass-cue-drag-target')) {
      const box = [...boxes.values()].find(item => item === element);
      const id = box?.dataset.cueId;
      const kind = box?.dataset.trackKind;
      const index = trackSegments(kind).findIndex(segment => segment?.id === id);
      if (index >= 0 && currentTargetId() !== id) {
        if (kind === 'overlay') selectOverlayCueRow(index);
        else if (kind === 'extension') MaweSelection.selectOnlyExtension(index, MaweMultiSubtitleCore.getActiveExtensionTrack());
        else MaweSelection.selectOnly(index);
      }
    }
    if (!target()?.segment.assOverride?.pos && !assCueScope().batch) return;
    const step = event.shiftKey ? 10 : 1;
    nudge(delta[0] * step, delta[1] * step, element);
  }, true);
  function currentTargetId() { return target()?.segment.id; }
  global.addEventListener('blur', () => {
    selectGesture = null;
    finish(true); finishScaleDrag(true); finishScaleWheel();
  });
  document.addEventListener('mawe:languagechange', () => sync());
  MaweCommands.onBeforeBegin(() => {
    if (scaleWheel) finishScaleWheel();
  });
  MaweAssCuePosition = Object.freeze({ sync,
    get dragging() { return Boolean(drag || scaleDrag || scaleWheel); },
    cancelDrag() {
      if (drag) { finish(true); return true; }
      if (scaleDrag) { finishScaleDrag(true); return true; }
      if (scaleWheel) { finishScaleWheel(true); return true; }
      return false;
    },
    commitDrag() {
      if (drag) { finish(); return true; }
      if (scaleDrag) { finishScaleDrag(); return true; }
      if (scaleWheel) { finishScaleWheel(); return true; }
      return false;
    },
  });

  sync();
}
