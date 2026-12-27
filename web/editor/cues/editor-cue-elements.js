import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweSelection } from './editor-selection.js';
import { selectOverlayCueRow } from './editor-overlay-cue-selection.js';
export let MaweCueElements;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { bindCueEvents } from './editor-cue-events.js';
import { scrollCueToCenter, setCueListIdentity } from './editor-cue-list-anchor.js';
import { bindExtensionCueEvents } from './editor-inline-edit.js';
import { applySearch } from './editor-search.js';
import { selectOnly, selectOnlyExtension, stickerUrl } from './editor-selection.js';
import { openStickerPreview } from './editor-sticker-picker.js';
import { formatTimelineTimecode, projectTimebase, timelineIsFrameMode } from './editor-timeline.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 字幕行元素构建：单列/双列 DOM、颜色与表情包呈现。
// 由 split-cluster codemod 自 editor.js 拆出。
// 字幕行元素构建：单列/双列 DOM、颜色与表情包呈现。
// 由 split-cluster codemod 自 editor.js 拆出。

export function initMaweCueElements() {
  function updateCueColorPresentation(el, colorBar, seg) {
  if (!el || !colorBar || !seg) return;

  // 颜色组可能在不重建字幕行的情况下从 head 变成 ref（或反过来）。
  // 绑定一次委托式处理器，之后只更新 class / style / data，不替换节点。
  if (!colorBar.dataset.colorRefHandlerBound) {
    colorBar.addEventListener('click', (event) => {
      if (!colorBar.classList.contains('is-ref')) return;
      event.stopPropagation();
      const row = colorBar.closest('.cue');
      const headIndex = Number(colorBar.dataset.colorRefHeadIdx);
      if (!Number.isInteger(headIndex) || headIndex < 0) return;
      const isExtension = row?.dataset.extIdx != null && row?.dataset.idx == null;
      const head = MaweCoreState.container.querySelector(
        isExtension ? `.cue[data-ext-idx="${headIndex}"]` : `.cue[data-idx="${headIndex}"]`,
      );
      if (!head) return;
      scrollCueToCenter(head);
      if (isExtension) selectOnlyExtension(headIndex);
      else selectOnly(headIndex);
    });
    colorBar.dataset.colorRefHandlerBound = 'true';
  }

  const speakerMode = MaweBoot.DATA.annotation_mode === 'speaker';
  const speaker = speakerMode ? AsrEditorUtils.resolveProjectSpeaker(MaweBoot.DATA, seg) : null;
  const view = speakerMode ? null : MaweMultiSubtitleCore.segmentPresentation(seg);
  const ref = !view?.color && view?.color_ref;
  const color = view?.color || ref;
  const value = speaker?.color || (color ? MaweColors.colorCssValue(color.name) : '');
  const title = speakerMode ? speakerDescription(speaker)
    : ref ? `↑ 属于第 ${Number(ref.headIdx) + 1} 条的颜色（${ref.name}）`
      : color ? `颜色：${color.name}` : '';

  // Do not clear and reapply the same styles and tooltip on every other cue.
  colorBar.toggleAttribute('data-speaker-project-content', speakerMode);
  colorBar.classList.toggle('has-color', Boolean(value && !ref));
  colorBar.classList.toggle('is-ref', Boolean(ref));
  el.classList.toggle('has-color', Boolean(value));
  if (colorBar.style.getPropertyValue('--color-bar') !== value) {
    colorBar.style.setProperty('--color-bar', value);
    el.style.setProperty('--color-bar', value);
  }
  if (ref) {
    colorBar.dataset.colorRefHeadIdx = String(ref.headIdx);
    colorBar.style.cursor = 'pointer';
  } else if (colorBar.dataset.colorRefHeadIdx != null) {
    delete colorBar.dataset.colorRefHeadIdx;
    colorBar.style.removeProperty('cursor');
  }
  if ((colorBar.getAttribute('title') ?? colorBar.getAttribute('data-title') ?? '') !== title) colorBar.title = title;
}



  function updateCueStickerPresentation(el, slotEl, seg, idx, { extensionTrack = null, overlayTrack = false } = {}) {
  if (!el || !slotEl || !seg) return;
  seg = MaweMultiSubtitleCore.segmentPresentation(seg);
  const isExtension = Boolean(extensionTrack);
  slotEl.classList.remove('ref');
  slotEl.replaceChildren();
  if (seg.sticker) {
    const img = document.createElement('img');
    img.src = stickerUrl(seg.sticker);
    img.alt = seg.sticker.name || '表情包';
    img.title = seg.sticker.name || '表情包';
    img.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!isExtension) openStickerPreview(idx, { overlay: overlayTrack });
    });
    const nameEl = document.createElement('div');
    nameEl.className = 'sname';
    nameEl.textContent = seg.sticker.name || '表情包';
    slotEl.append(img, nameEl);
  } else if (seg.sticker_ref) {
    // 跨多句的引用，只显示名称（带↑标识属于上方）
    slotEl.classList.add('ref');
    const refEl = document.createElement('div');
    const headIndex = Number(seg.sticker_ref.headIdx);
    const name = seg.sticker_ref.name || '表情包';
    refEl.className = 'sref';
    refEl.textContent = `↑ ${name}`;
    refEl.title = `属于上方第 ${Number.isInteger(headIndex) ? headIndex + 1 : '?'} 条的表情包`;
    refEl.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!Number.isInteger(headIndex) || headIndex < 0) return;
      const head = MaweCoreState.container.querySelector(
        isExtension ? `.cue[data-ext-idx="${headIndex}"]`
          : overlayTrack ? `.overlay-track-cue[data-overlay-idx="${headIndex}"]`
            : `.cue[data-idx="${headIndex}"]`,
      );
      if (!head) return;
      scrollCueToCenter(head);
      if (isExtension) selectOnlyExtension(headIndex, extensionTrack);
      else if (overlayTrack) selectOverlayCueRow(headIndex);
      else selectOnly(headIndex);
    });
    slotEl.appendChild(refEl);
  }
}



  function speakerUi(zh, en) { return MAWE_I18N?.language === 'en' ? en : (MAWE_I18N?.translateText?.(zh) ?? zh); }

  function speakerName(speaker) {
    return speaker ? (speaker.name || speakerUi('未命名说话人', 'Unnamed speaker'))
      : speakerUi('未分配', 'Unassigned');
  }

  function speakerDescription(speaker) {
    const name = speakerName(speaker);
    const prefix = speakerUi('说话人：', 'Speaker: ');
    return speaker ? `${prefix}${name}（${speaker.id}）` : `${prefix}${name}`;
  }

  function refreshSpeakerBadge(badge, speaker) {
    badge.hidden = !speaker;
    const name = speakerName(speaker);
    const title = speakerDescription(speaker);
    if (badge.textContent !== name) badge.textContent = name;
    if ((badge.getAttribute('title') ?? badge.getAttribute('data-title')) !== title) badge.title = title;
    badge.classList.toggle('unassigned', !speaker);
    if (speaker) {
      badge.dataset.speakerId = speaker.id;
      badge.style.setProperty('--speaker-color', speaker.color);
    } else {
      delete badge.dataset.speakerId;
      badge.style.removeProperty('--speaker-color');
    }
  }

  function appendSpeakerBadge(parent, segment, before = null) {
    // Plain color projects have no speaker UI to display or translate.
    if (!MaweBoot.DATA.speakers?.length && MaweBoot.DATA.annotation_mode !== 'speaker') return;
    const speaker = AsrEditorUtils.resolveProjectSpeaker(MaweBoot.DATA, segment);
    const badge = document.createElement('span');
    badge.className = 'cue-speaker-badge';
    badge.dataset.speakerProjectContent = '';
    refreshSpeakerBadge(badge, speaker);
    parent.insertBefore(badge, before);
  }

  function refreshCueSpeakerPresentation(el, segment, { identity, modeChanged }) {
    if (!segment) return;
    const badge = el.querySelector('.cue-speaker-badge');
    const speakerMode = MaweBoot.DATA.annotation_mode === 'speaker';
    const changed = badge?.dataset.speakerId !== (segment.speaker ?? undefined)
      || (identity && identity === segment.speaker);
    if (!changed && !modeChanged) return;
    if (!speakerMode && !MaweBoot.DATA.speakers?.length) badge?.remove();
    else if (!badge && changed) {
      const parent = el.querySelector('.multi-cue-column-header') || el;
      appendSpeakerBadge(parent, segment, parent.querySelector('.sticker-slot'));
    } else if (changed) refreshSpeakerBadge(badge, AsrEditorUtils.resolveProjectSpeaker(MaweBoot.DATA, segment));
    if (modeChanged || speakerMode) updateCueColorPresentation(el, el.querySelector('.color-bar'), segment);
  }

  document.addEventListener('mawe:languagechange', () => {
    document.querySelectorAll('.cue-speaker-badge').forEach(badge => {
      const speaker = (MaweBoot.DATA.speakers || []).find(entry => entry.id === /** @type {HTMLElement} */ (badge).dataset.speakerId) || null;
      refreshSpeakerBadge(badge, speaker);
      if (speaker && MaweBoot.DATA.annotation_mode === 'speaker') {
        const bar = badge.parentElement?.querySelector(':scope > .color-bar');
        if (bar) /** @type {HTMLElement} */ (bar).title = speakerDescription(speaker);
      }
    });
    // Unassigned rows may have no badge when speaker mode is first enabled.
    if (MaweBoot.DATA.annotation_mode === 'speaker') {
      const unassigned = speakerDescription(null);
      document.querySelectorAll('.cue .color-bar:not(.has-color)').forEach(bar => {
        /** @type {HTMLElement} */ (bar).title = unassigned;
      });
    }
  });

  function buildCueEl(seg, idx, { extensionTrack = null, overlayTrack = false } = {}) {
  const isExtension = Boolean(extensionTrack);
  const isOverlay = Boolean(overlayTrack);
  const el = document.createElement('div');
  // 叠加行不参与多重字幕的双列结构：不携带 multi-cue / data-mainIdx，
  // 否则会被列表的选中、搜索、hover 等主轨逻辑误当成一条主字幕行。
  el.className = MaweMultiSubtitleCore.multiSubtitleVisible() && !isOverlay ? 'cue multi-cue' : 'cue';
  setCueListIdentity(el, seg, extensionTrack);
  if (isExtension) {
    el.classList.add('multi-extension-cue');
    el.dataset.extIdx = String(idx);
  } else if (!isOverlay) {
    el.dataset.idx = idx;
    if (MaweMultiSubtitleCore.multiSubtitleVisible()) el.dataset.mainIdx = String(idx);
  }
  if (seg._dirty) el.classList.add('dirty');
  if (seg.disabled) el.classList.add('disabled');

  // 颜色条（最左）
  const colorBar = document.createElement('span');
  colorBar.className = 'color-bar';
  updateCueColorPresentation(el, colorBar, seg);

  const indexEl = document.createElement('span');
  indexEl.className = 'index';
  indexEl.textContent = isOverlay ? `叠${idx + 1}` : String(idx + 1);

  const timeEl = document.createElement('span');
  timeEl.className = 'time';
  const timeStartEl = document.createElement('span');
  timeStartEl.className = 'time-start';
  timeStartEl.textContent = fmtShort(seg.start);
  const timeArrowEl = document.createElement('span');
  timeArrowEl.className = 'time-arrow';
  timeArrowEl.textContent = '→';
  const timeEndEl = document.createElement('span');
  timeEndEl.className = 'time-end';
  timeEndEl.textContent = fmtShort(seg.end);
  timeEl.append(timeStartEl, timeArrowEl, timeEndEl);

  // 表情包槽位
  const slotEl = document.createElement('span');
  slotEl.className = 'sticker-slot';
  updateCueStickerPresentation(el, slotEl, seg, idx, { extensionTrack, overlayTrack });

  const textEl = document.createElement('span');
  textEl.className = 'text';
  setTextHtml(textEl, seg.text, MaweDom.searchEl.value);

  const cntEl = document.createElement('span');
  cntEl.className = 'charcount';
  applyCharCount(
    cntEl,
    seg.text,
    isExtension ? MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(extensionTrack, seg) : MaweMultiSubtitleCore.getMainSubtitleSplitMode(seg),
  );

  el.appendChild(colorBar);
  el.appendChild(indexEl);
  el.appendChild(timeEl);
  appendSpeakerBadge(el, seg);
  el.appendChild(slotEl);
  el.appendChild(textEl);
  el.appendChild(cntEl);

  if (isExtension) bindExtensionCueEvents(el, idx, extensionTrack);
  else if (!overlayTrack) bindCueEvents(el, idx);
  return el;
}



  function buildMultiTimeEl(segment) {
    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = `${fmtShort(segment.start)} → ${fmtShort(segment.end)}`;
    return time;
  }



  // A fresh index per list render avoids scanning every binding for every row.
  // Keep target IDs raw: bindingForSegment compares the normalized cue ID to
  // target.segment_id with strict equality and filters by target.track_id.
  function buildBoundExtensionIds(bindings, trackId) {
    const ids = new Set();
    (bindings || []).forEach((binding) => {
      if (!trackId || binding.target?.track_id === trackId) ids.add(binding.target?.segment_id);
    });
    return ids;
  }

  function buildMultiCueColumn(segment, index, track, kind, boundExtensionIds = null) {
    const column = document.createElement('div');
    column.className = `multi-cue-column ${kind}`;
    if (!segment) {
      column.classList.add('multi-cue-empty');
      column.textContent = '—';
      return column;
    }
    if (segment._dirty) column.classList.add('dirty');
    if (segment.disabled) column.classList.add('disabled');
    const header = document.createElement('div');
    header.className = 'multi-cue-column-header';
    const indexEl = document.createElement('span');
    indexEl.className = 'index';
    indexEl.textContent = `${kind === 'main' ? '主字幕' : '副字幕'} ${index + 1}`;
    header.append(indexEl, buildMultiTimeEl(segment));
    appendSpeakerBadge(header, segment);
    const text = document.createElement('span');
    text.className = 'text';
    setTextHtml(text, segment.text || '', MaweDom.searchEl.value);
    column.append(header, text);
    if (kind === 'extension') {
      const id = boundExtensionIds ? AsrEditorUtils.stableId(segment.id) : null;
      const bound = boundExtensionIds
        ? Boolean(id && boundExtensionIds.has(id))
        : Boolean(MaweMultiSubtitleCore.bindingForExtensionIndex(index, track));
      if (!bound) column.classList.add('unbound');
      column.dataset.extIdx = String(index);
    } else {
      column.dataset.mainIdx = String(index);
    }
    column.dataset.start = String(segment.start);
    column.dataset.end = String(segment.end);
    return column;
  }



  function buildExtensionCueEl(seg, idx, track) {
    return buildCueEl(seg, idx, { extensionTrack: track });
  }



  function bindDualRowEvents(row, track) {
    if (row.dataset.mainIdx != null) bindCueEvents(row, Number(row.dataset.mainIdx));
    if (row.dataset.extIdx != null) {
      const column = row.querySelector('.multi-cue-column.extension');
      bindExtensionCueEvents(column, Number(row.dataset.extIdx), track, row);
    }
  }

  // Attach the existing row handlers in the capture phase, before the first event
  // reaches that row. Untouched bilingual rows need no per-cue event closures.
  function bindBatchedDualCueEvents(batch, track) {
    const active = new WeakSet();
    function prepare(event) {
      const row = event.target instanceof Element && event.target.closest('.multi-dual-cue');
      if (!row || active.has(row)) return;
      active.add(row);
      bindDualRowEvents(row, track);
    }
    for (const type of ['pointerdown', 'pointermove', 'pointerleave', 'click', 'dblclick', 'contextmenu']) {
      batch.addEventListener(type, prepare, { capture: true });
    }
  }

  function buildDualCueEl(mainIndex, extensionIndex, track, boundExtensionIds = null, deferEvents = false) {
    const main = mainIndex == null ? null : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex];
    const extension = extensionIndex == null ? null : track.segments[extensionIndex];
    const el = document.createElement('div');
    el.className = 'cue multi-cue multi-dual-cue';
    if (main) setCueListIdentity(el, main);
    if (extension) setCueListIdentity(el, extension, track);
    if (mainIndex != null) {
      el.dataset.mainIdx = String(mainIndex);
      el.dataset.idx = String(mainIndex);
    }
    if (extensionIndex != null) el.dataset.extIdx = String(extensionIndex);
    el.append(
      buildMultiCueColumn(main, mainIndex ?? -1, track, 'main'),
      buildMultiCueColumn(extension, extensionIndex ?? -1, track, 'extension', boundExtensionIds),
    );
    if (!deferEvents) bindDualRowEvents(el, track);
    return el;
  }



  function fmtShort(ms) {
    if (timelineIsFrameMode()) {
      return formatTimelineTimecode(
        ms,
        projectTimebase().fps,
        MaweSettings.EDITOR_SETTINGS.timelineTimecodeSeparator,
      );
    }
    const s = ms / 1000;
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2,'0')}:${(s - m * 60).toFixed(3).padStart(6,'0')}`;
  }



  function fmtSrtTime(ms) {
    ms = Math.max(0, Math.round(ms));
    const h = Math.floor(ms / 3600000); ms -= h * 3600000;
    const m = Math.floor(ms / 60000); ms -= m * 60000;
    const s = Math.floor(ms / 1000); ms -= s * 1000;
    const pad = (n, w) => String(n).padStart(w, '0');
    return `${pad(h,2)}:${pad(m,2)}:${pad(s,2)},${pad(ms,3)}`;
  }



  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }



  function setTextHtml(el, text, query) {
    const source = String(text ?? '');
    if (!query) {
      if (source && !source.includes('\n')) {
        el.textContent = source;
        return;
      }
      el.innerHTML = '';
      source.split('\n').forEach((line, i) => {
        if (i > 0) el.appendChild(document.createElement('br'));
        el.appendChild(document.createTextNode(line));
      });
      return;
    }
    const re = buildSearchRegex(query, false);
    let html = '';
    for (const line of source.split('\n').map(escapeHtml)) {
      if (html) html += '<br>';
      if (!re) { html += line; continue; }
      html += line.replace(re, m => `<mark>${m}</mark>`);
    }
    el.innerHTML = html;
  }



  function buildSearchRegex(query, caseSensitive) {
    if (!query) return null;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped, caseSensitive ? 'g' : 'gi');
  }



  // === 字数 ===
  function calcCharWidth(text, mode = null) {
    return mode
      ? AsrEditorUtils.countSubtitleUnits(text, mode)
      : AsrEditorUtils.countTextUnits(text);
  }


  function getCharCountThreshold() {
    const v = Number(MaweSettings.EDITOR_SETTINGS.cueListCharcountThreshold);
    return Number.isFinite(v) && v > 0
      ? MaweSettings.clampCharcountThreshold(v)
      : MaweSettings.DEFAULT_EDITOR_SETTINGS.cueListCharcountThreshold;
  }


  function syncCharCountThresholdInputs(value = getCharCountThreshold()) {
    const threshold = MaweSettings.clampCharcountThreshold(value);
    const text = String(threshold);
    if (MaweDom.cueListCharcountThresholdInput) MaweDom.cueListCharcountThresholdInput.value = text;
    if (MaweDom.timedTextEditCharcountThresholdInput) MaweDom.timedTextEditCharcountThresholdInput.value = text;
    return threshold;
  }


  function handleCharCountThresholdInput(input) {
    const value = Number(input?.value);
    if (Number.isFinite(value) && value >= 1 && value <= 200) {
      const threshold = syncCharCountThresholdInputs(value);
      MaweSettings.updateEditorSettings({ cueListCharcountThreshold: threshold });
    }
    updateTimedTextEditSingleGuide();
    refreshAllCharCounts();
    if (document.getElementById('filter-over').classList.contains('active')) {
      applySearch(MaweDom.searchEl.value);
    }
  }


  function updateTimedTextEditSingleGuide() {
    if (!MaweDom.timedTextEditSingleEditor) return;
    MaweDom.timedTextEditSingleEditor.style.setProperty(
      '--timed-text-edit-line-width',
      `${getCharCountThreshold()}em`,
    );
  }


  function applyCharCount(cntEl, text, mode = null) {
    if (!cntEl) return;
    const w = calcCharWidth(text, mode);
    cntEl.textContent = Number.isInteger(w) ? String(w) : w.toFixed(1);
    cntEl.classList.toggle('over', w > getCharCountThreshold());
  }



  function splitCueVisibilityKey(kind, segment, trackId = null) {
    const id = segment?.id;
    if (!id) return null;
    return kind === 'extension'
      ? `extension:${trackId || ''}:${id}`
      : `main:${id}`;
  }



  function temporaryVisibleSplitCueKeysForElement(element) {
    if (!element) return [];
    const keys = [];
    const mainIndex = element.dataset.mainIdx != null
      ? Number(element.dataset.mainIdx)
      : (element.dataset.idx != null ? Number(element.dataset.idx) : -1);
    const extensionIndex = element.dataset.extIdx != null ? Number(element.dataset.extIdx) : -1;
    if (Number.isInteger(mainIndex) && mainIndex >= 0) {
      const key = splitCueVisibilityKey('main', AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex]);
      if (key) keys.push(key);
    }
    const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
    if (Number.isInteger(extensionIndex) && extensionIndex >= 0 && extensionTrack) {
      const key = splitCueVisibilityKey(
        'extension', extensionTrack.segments[extensionIndex], extensionTrack.id,
      );
      if (key) keys.push(key);
    }
    return keys;
  }



  function cueElementHasTemporarySplitVisibility(element) {
    return temporaryVisibleSplitCueKeysForElement(element)
      .some((key) => MaweSelection.temporaryVisibleSplitCueKeys.has(key));
  }



  function clearTemporaryVisibleSplitCues() {
    MaweSelection.temporaryVisibleSplitCueKeys.clear();
  }



  function rememberTemporaryVisibleSplitCues({
    mainSegments = [],
    extensionSegments = [],
    extensionTrackId = null,
  } = {}) {
    if (!MaweSettings.EDITOR_SETTINGS.cueListKeepSplitVisible) return;
    if (!document.getElementById('filter-over')?.classList.contains('active')) return;
    mainSegments.forEach((segment) => {
      const key = splitCueVisibilityKey('main', segment);
      if (key) MaweSelection.temporaryVisibleSplitCueKeys.add(key);
    });
    extensionSegments.forEach((segment) => {
      const key = splitCueVisibilityKey('extension', segment, extensionTrackId);
      if (key) MaweSelection.temporaryVisibleSplitCueKeys.add(key);
    });
  }



  function releaseTemporaryVisibleSplitCuesUnless(kind, index, track = null) {
    if (!MaweSelection.temporaryVisibleSplitCueKeys.size) return;
    const segments = kind === 'extension'
      ? (track?.segments || MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
      : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const segment = segments[index];
    const key = splitCueVisibilityKey(kind, segment, kind === 'extension' ? track?.id : null);
    if (key && MaweSelection.temporaryVisibleSplitCueKeys.has(key)) return;
    clearTemporaryVisibleSplitCues();
    applySearch(MaweDom.searchEl.value);
  }



  function refreshAllCharCounts() {
    const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
    MaweCoreState.container.querySelectorAll('.cue').forEach(el => {
      const idx = Number.parseInt(el.dataset.idx, 10);
      const extensionIdx = Number.parseInt(el.dataset.extIdx, 10);
      const cntEl = el.querySelector('.charcount');
      const segment = Number.isInteger(extensionIdx) && extensionTrack
        ? extensionTrack.segments[extensionIdx]
        : (Number.isInteger(idx) ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx] : null);
      const mode = Number.isInteger(extensionIdx) && extensionTrack
        ? MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(extensionTrack, segment)
        : MaweMultiSubtitleCore.getMainSubtitleSplitMode(segment);
      if (cntEl && segment) applyCharCount(cntEl, segment.text, mode);
    });
  }

  MaweCueElements = Object.freeze({
    refreshCueSpeakerPresentation,
    updateCueColorPresentation,
    updateCueStickerPresentation,
    speakerUi,
    speakerName,
    speakerDescription,
    buildCueEl,
    buildMultiTimeEl,
    buildBoundExtensionIds,
    buildMultiCueColumn,
    buildExtensionCueEl,
    buildDualCueEl,
    bindBatchedDualCueEvents,
    fmtShort,
    fmtSrtTime,
    escapeHtml,
    setTextHtml,
    buildSearchRegex,
    calcCharWidth,
    getCharCountThreshold,
    syncCharCountThresholdInputs,
    handleCharCountThresholdInput,
    updateTimedTextEditSingleGuide,
    applyCharCount,
    splitCueVisibilityKey,
    temporaryVisibleSplitCueKeysForElement,
    cueElementHasTemporarySplitVisibility,
    clearTemporaryVisibleSplitCues,
    rememberTemporaryVisibleSplitCues,
    releaseTemporaryVisibleSplitCuesUnless,
    refreshAllCharCounts
  });
}

export function updateCueColorPresentation(...args) { return MaweCueElements.updateCueColorPresentation(...args); }
export function speakerName(...args) { return MaweCueElements.speakerName(...args); }
export function refreshCueSpeakerPresentation(...args) { return MaweCueElements.refreshCueSpeakerPresentation(...args); }
export function updateCueStickerPresentation(...args) { return MaweCueElements.updateCueStickerPresentation(...args); }
export function buildCueEl(...args) { return MaweCueElements.buildCueEl(...args); }
export function buildMultiTimeEl(...args) { return MaweCueElements.buildMultiTimeEl(...args); }
export function buildMultiCueColumn(...args) { return MaweCueElements.buildMultiCueColumn(...args); }
export function buildExtensionCueEl(...args) { return MaweCueElements.buildExtensionCueEl(...args); }
export function buildBoundExtensionIds(...args) { return MaweCueElements.buildBoundExtensionIds(...args); }
export function bindBatchedDualCueEvents(...args) { return MaweCueElements.bindBatchedDualCueEvents(...args); }
export function buildDualCueEl(...args) { return MaweCueElements.buildDualCueEl(...args); }
export function fmtShort(...args) { return MaweCueElements.fmtShort(...args); }
export function fmtSrtTime(...args) { return MaweCueElements.fmtSrtTime(...args); }
export function escapeHtml(...args) { return MaweCueElements.escapeHtml(...args); }
export function setTextHtml(...args) { return MaweCueElements.setTextHtml(...args); }
export function buildSearchRegex(...args) { return MaweCueElements.buildSearchRegex(...args); }
export function calcCharWidth(...args) { return MaweCueElements.calcCharWidth(...args); }
export function getCharCountThreshold(...args) { return MaweCueElements.getCharCountThreshold(...args); }
export function syncCharCountThresholdInputs(...args) { return MaweCueElements.syncCharCountThresholdInputs(...args); }
export function handleCharCountThresholdInput(...args) { return MaweCueElements.handleCharCountThresholdInput(...args); }
export function updateTimedTextEditSingleGuide(...args) { return MaweCueElements.updateTimedTextEditSingleGuide(...args); }
export function applyCharCount(...args) { return MaweCueElements.applyCharCount(...args); }
export function splitCueVisibilityKey(...args) { return MaweCueElements.splitCueVisibilityKey(...args); }
export function temporaryVisibleSplitCueKeysForElement(...args) { return MaweCueElements.temporaryVisibleSplitCueKeysForElement(...args); }
export function cueElementHasTemporarySplitVisibility(...args) { return MaweCueElements.cueElementHasTemporarySplitVisibility(...args); }
export function clearTemporaryVisibleSplitCues(...args) { return MaweCueElements.clearTemporaryVisibleSplitCues(...args); }
export function rememberTemporaryVisibleSplitCues(...args) { return MaweCueElements.rememberTemporaryVisibleSplitCues(...args); }
export function releaseTemporaryVisibleSplitCuesUnless(...args) { return MaweCueElements.releaseTemporaryVisibleSplitCuesUnless(...args); }
export function refreshAllCharCounts(...args) { return MaweCueElements.refreshAllCharCounts(...args); }
