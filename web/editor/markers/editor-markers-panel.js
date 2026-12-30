import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import * as markerEditing from './editor-marker-editing.js';
export let MaweMarkersPanel;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 「标记与区段」管理窗：搜索、过滤、定位试听与逐项编辑。
// 列表与编辑卡片全部由本模块渲染（textContent 组装，不拼 HTML 字符串）；
// 数据变更一律经 MaweMarkerEditing，撤销/重做、保存脏标记与波形轨道刷新
// 都由那一层统一处理，这里只负责展示与输入采集。
export function initMaweMarkersPanel() {
  // 管理窗私有 UI 状态：过滤条件、选中高亮项与展开编辑项（不进工程数据）。
  const filter = { query: '', kind: 'all', color: 'all', review: 'all' };
  let selectedMarkerId = null;
  let editingMarkerId = null;
  let colorFilterSynced = false;
  let batchMode = false;
  const showNotesToggle = /** @type {HTMLInputElement} */ (document.getElementById('markers-show-notes'));
  const checkedMarkerIds = new Set();

  function renderBatchActions(visible = filteredMarkers()) {
    if (MaweDom.markersBatchSelectButton) {
      MaweDom.markersBatchSelectButton.textContent = batchMode ? MAWE_I18N.t('ui.exit.batch.selection') : MAWE_I18N.t('ui.batch.select');
      MaweDom.markersBatchSelectButton.setAttribute('aria-pressed', String(batchMode));
    }
    if (MaweDom.markersBatchActions) MaweDom.markersBatchActions.hidden = !batchMode;
    if (MaweDom.markersSelectAllButton) {
      MaweDom.markersSelectAllButton.disabled = !visible.length;
      MaweDom.markersSelectAllButton.textContent = visible.length && visible.every(marker => checkedMarkerIds.has(marker.id))
        ? MAWE_I18N.t('ui.deselect.all') : MAWE_I18N.t('ui.select.all');
    }
    if (MaweDom.markersDeleteSelectedButton) MaweDom.markersDeleteSelectedButton.disabled = !checkedMarkerIds.size;
    if (MaweDom.markersSelectionSummary) MaweDom.markersSelectionSummary.textContent = `已选 ${checkedMarkerIds.size} 项`;
  }

  function resetSelection() {
    batchMode = false;
    checkedMarkerIds.clear();
    selectedMarkerId = null;
    editingMarkerId = null;
    render();
  }

  function markerUtils() {
    return AsrEditorUtils;
  }


  function formatMarkerTime(ms) {
    const value = Math.max(0, Math.round(Number(ms) || 0));
    const totalSeconds = Math.floor(value / 1000);
    const milliseconds = value % 1000;
    const seconds = totalSeconds % 60;
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600);
    const pad = (num, width = 2) => String(num).padStart(width, '0');
    const base = hours
      ? `${hours}:${pad(minutes)}:${pad(seconds)}`
      : `${minutes}:${pad(seconds)}`;
    return `${base}.${pad(milliseconds, 3)}`;
  }


  function currentFilter() {
    return {
      query: filter.query.trim(),
      kind: filter.kind,
      color: filter.color,
      review: filter.review,
    };
  }


  function filteredMarkers() {
    return markerUtils().filterMarkers(markerEditing.getMarkers(), currentFilter());
  }


  // 搜索词按字面匹配；名称与备注仍由文本节点渲染，不将工程内容解析为 HTML。
  function appendSearchHighlightedText(container, value) {
    const text = String(value ?? '');
    const query = filter.query.trim();
    if (!query) {
      container.textContent = text;
      return;
    }
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      container.appendChild(document.createTextNode(text.slice(cursor, match.index)));
      const highlight = document.createElement('mark');
      highlight.className = 'markers-search-match';
      highlight.textContent = match[0];
      container.appendChild(highlight);
      cursor = match.index + match[0].length;
    }
    container.appendChild(document.createTextNode(text.slice(cursor)));
  }


  // 颜色过滤下拉：按当前工程中出现的颜色去重；保留已选值（颜色消失时回退 all）。
  function syncColorFilterOptions(markers) {
    if (!MaweDom.markersFilterColor) return;
    const colors = [];
    for (const marker of markers) {
      const color = markerUtils().normalizeMarkerColor(marker.color);
      if (!colors.includes(color)) colors.push(color);
    }
    const select = MaweDom.markersFilterColor;
    const previous = colorFilterSynced ? select.value : filter.color;
    select.replaceChildren();
    const allOption = document.createElement('option');
    allOption.value = 'all';
    allOption.textContent = MAWE_I18N.t('ui.all');
    select.appendChild(allOption);
    for (const color of colors.slice(0, 64)) {
      const option = document.createElement('option');
      option.value = color;
      // 预设颜色显示中文名称（蓝/青/绿…），自定义颜色显示色值本身。
      option.textContent = markerUtils().markerPresetColorLabel(color) || color;
      select.appendChild(option);
    }
    filter.color = previous !== 'all' && colors.includes(previous) ? previous : 'all';
    select.value = filter.color;
    colorFilterSynced = true;
  }


  // 摘要行：无过滤时显示全部统计；有过滤时左侧更新为过滤结果。
  function renderSummary(markers, visible) {
    if (!MaweDom.markersSummary) return;
    const utils = markerUtils();
    const filterActive = Boolean(filter.query.trim())
      || filter.kind !== 'all' || filter.color !== 'all' || filter.review !== 'all';
    const list = filterActive ? visible : markers;
    const summary = utils.markerSummary(list);
    if (!summary.total) {
      MaweDom.markersSummary.textContent = filterActive
        ? MAWE_I18N.t('ui.no.markers.match.the.current.filters')
        : MAWE_I18N.t('ui.no.markers.yet.double.click.empty.space.in.the');
      return;
    }
    const head = filterActive ? `过滤 ${summary.total} 项` : `共 ${summary.total} 项`;
    const parts = [`${head}：标记 ${summary.markers} · 区段 ${summary.regions}`];
    if (summary.pending) parts.push(`待复核 ${summary.pending}`);
    MaweDom.markersSummary.textContent = parts.join('；');
  }


  function buildReviewBadge(marker) {
    if (marker.review?.status !== 'pending' && marker.review?.status !== 'confirmed') return null;
    const badge = document.createElement('span');
    badge.className = `markers-review-badge ${marker.review.status}`;
    badge.textContent = marker.review.status === 'pending' ? MAWE_I18N.t('ui.pending.review') : MAWE_I18N.t('ui.confirmed');
    if (marker.review.reason) {
      badge.title = marker.review.reason;
      badge.dataset.markerProjectReason = 'true';
    }
    return badge;
  }


  function isAiCleanupReviewMarker(marker) {
    if (typeof marker?.id !== 'string') return false;
    if (markerUtils().isAiCleanupRemovalMarker(marker)) return true;
    if (isAiCleanupReviewMuted(marker.id)) return true;
    const start = Number(marker?.start);
    const end = Number(marker?.end);
    const hasReviewState = marker.review?.status === 'pending' || marker.review?.status === 'confirmed';
    return /^\[AI\]\s*/i.test(String(marker.note || '').trim())
      && Number.isFinite(start)
      && Number.isFinite(end)
      && end > start
      && hasReviewState;
  }


  function isAiCleanupReviewMuted(markerId) {
    const source = MaweGapRemoveData.getGapRemoveData(false)?.provenance?.sources?.ai_cleanup_review;
    return Array.isArray(source) && source.some((range) => (
      (range.review_marker_id || range.id) === markerId
    ));
  }


  function aiCleanupReviewMuteState(markerId, marker = markerEditing.findMarker(markerId)) {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const automatic = markerUtils().isAiCleanupRemovalMarker(marker);
    const ranges = state?.provenance?.sources?.ai_cleanup_review;
    const ownedRanges = Array.isArray(ranges) ? ranges.filter((range) => (
      (range.review_marker_id || range.id) === markerId
    )) : [];
    if (!ownedRanges.length && !automatic) {
      return { owned: false, matchesCurrentRange: false, removed: false, partiallyRemoved: false };
    }
    const markerStart = Math.round(Number(marker?.start));
    const markerEnd = Math.round(Number(marker?.end));
    // 来源裁剪可拆出多条归属片段；当前区段包含全部片段时仍关联同一静音。
    // 没有另存原始几何，包围这些片段的区段扩大也按此几何关联解释。
    const matchesCurrentRange = Number.isFinite(markerStart) && Number.isFinite(markerEnd)
      && markerEnd > markerStart
      && (automatic || (ownedRanges.every((range) => range.start >= markerStart && range.end <= markerEnd)
        && ownedRanges.some((range) => range.start < markerEnd && range.end > markerStart)));

    const removedGaps = (Array.isArray(state?.gaps) ? state.gaps : [])
      .filter((gap) => gap?.removed !== false)
      .map((gap) => ({ start: Number(gap.start), end: Number(gap.end) }))
      .filter((gap) => Number.isFinite(gap.start) && Number.isFinite(gap.end) && gap.end > gap.start)
      .sort((left, right) => left.start - right.start || left.end - right.end);
    const overlapsRemoved = (range) => removedGaps.some((gap) => gap.start < range.end && gap.end > range.start);
    const isFullyRemoved = (range) => {
      let cursor = Number(range.start);
      const end = Number(range.end);
      for (const gap of removedGaps) {
        if (gap.end <= cursor) continue;
        if (gap.start > cursor) return false;
        cursor = Math.max(cursor, gap.end);
        if (cursor >= end) return true;
      }
      return cursor >= end;
    };
    const currentRange = { start: markerStart, end: markerEnd };
    const removed = matchesCurrentRange && isFullyRemoved(currentRange);
    return {
      owned: ownedRanges.length > 0,
      automatic,
      matchesCurrentRange,
      removed,
      partiallyRemoved: matchesCurrentRange && !removed && overlapsRemoved(currentRange),
    };
  }


  function updateAiCleanupReviewMuteButton(button, markerId) {
    if (!button) return;
    button.hidden = !isAiCleanupReviewMarker(markerEditing.findMarker(markerId));
    const status = aiCleanupReviewMuteState(markerId);
    if (status.automatic) {
      const removed = status.removed || status.partiallyRemoved;
      const label = removed ? MAWE_I18N.t('ui.restore') : MAWE_I18N.t('ui.remove');
      const title = removed ? MAWE_I18N.t('ui.restore.audio.in.this.region.subtitle.visibility.is.controlled') : MAWE_I18N.t('ui.remove.audio.in.this.region');
      button.textContent = label;
      button.title = title;
      button.setAttribute('aria-pressed', String(removed));
      button.classList.toggle('is-muted', removed);
      return;
    }
    const label = !status.owned ? MAWE_I18N.t('ui.set.mute')
      : !status.matchesCurrentRange ? MAWE_I18N.t('ui.remove.previous.mute')
        : status.removed ? MAWE_I18N.t('ui.muted')
          : status.partiallyRemoved ? MAWE_I18N.t('ui.partially.muted') : MAWE_I18N.t('ui.unmute');
    const title = status.owned
      ? status.matchesCurrentRange
        ? MAWE_I18N.t('ui.cancel.only.removes.the.mute.source.for.this.ai')
        : MAWE_I18N.t('ui.this.review.region.was.edited.clicking.removes.only.its')
      : MAWE_I18N.t('ui.mute.the.media.region.linked.to.this.ai.review');
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-pressed', String(status.owned));
    button.classList.toggle('is-muted', status.owned);
  }


  function createAiCleanupReviewMuteButton(markerId, isCurrent = () => true) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'markers-ai-review-mute-toggle';
    button.dataset.aiCleanupReviewMute = markerId;
    updateAiCleanupReviewMuteButton(button, markerId);
    button.addEventListener('click', () => {
      if (!isCurrent()) return;
      const marker = markerEditing.findMarker(markerId);
      const result = marker && MaweGapRemoveUi.toggleAiCleanupReviewMute(marker);
      if (!result?.changed) {
        MaweHint.flashHint(MAWE_I18N.t('ui.could.not.mute.this.review.region.check.its.start'), 'warning');
        return;
      }
      MaweHint.flashHint(
        result.automatic
          ? (result.muted ? MAWE_I18N.t('ui.removed.audio.in.the.ai.region') : MAWE_I18N.t('ui.restored.audio.in.the.ai.region'))
          : (result.muted ? MAWE_I18N.t('ui.muted.the.ai.review.region') : MAWE_I18N.t('ui.unmuted.the.ai.review.region')),
        'success',
      );
      refreshAiCleanupReviewMuteButtons();
    });
    return button;
  }


  function updateAiCleanupReviewStatusButton(button, marker) {
    if (!button || !marker) return;
    const status = aiCleanupReviewMuteState(marker.id);
    const removed = status.matchesCurrentRange && status.removed;
    const partiallyRemoved = status.matchesCurrentRange && status.partiallyRemoved;
    const restored = status.automatic && !removed && !partiallyRemoved;
    const label = removed ? MAWE_I18N.t('ui.removed')
      : partiallyRemoved ? MAWE_I18N.t('ui.partially.removed')
        : restored ? MAWE_I18N.t('ui.restored')
        : marker.review?.status === 'pending' ? MAWE_I18N.t('ui.pending.review')
          : marker.review?.status === 'confirmed' ? MAWE_I18N.t('ui.confirmed') : MAWE_I18N.t('ui.none');
    button.textContent = label;
    button.classList.toggle('pending', !removed && !partiallyRemoved && marker.review?.status === 'pending');
    button.classList.toggle('confirmed', !removed && !partiallyRemoved && marker.review?.status === 'confirmed');
    button.classList.toggle('removed', removed);
    button.classList.toggle('partially-removed', partiallyRemoved);
    button.classList.toggle('restored', restored);
    button.disabled = status.automatic || removed || partiallyRemoved;
    const title = status.automatic ? MAWE_I18N.t('ui.restore.audio.in.this.region.subtitle.visibility.is.controlled')
      : removed || partiallyRemoved
      ? (removed ? MAWE_I18N.t('ui.ai.review.region.removed') : MAWE_I18N.t('ui.ai.review.region.partially.removed'))
      : String(marker.review?.reason || '');
    button.title = title;
    if (marker.review?.reason && !removed && !partiallyRemoved && !status.automatic) {
      button.dataset.markerProjectReason = 'true';
    } else {
      delete button.dataset.markerProjectReason;
    }
  }


  function refreshAiCleanupReviewMuteButtons() {
    const list = MaweDom.markersList;
    if (list) {
      list.querySelectorAll('[data-ai-cleanup-review-mute]').forEach((button) => {
        updateAiCleanupReviewMuteButton(button, button.dataset.aiCleanupReviewMute);
      });
      list.querySelectorAll('[data-ai-cleanup-review-status]').forEach((button) => {
        const marker = markerEditing.findMarker(button.dataset.aiCleanupReviewStatus);
        updateAiCleanupReviewStatusButton(button, marker);
      });
    }
    MaweCoreState.waveformEditor?.syncMarkerQuickEdit?.();
  }


  // 编辑卡片：仅选中项展开。所有输入只在 change 时提交，避免高频重渲染打断输入。
  function buildMarkerEditor(marker) {
    const utils = markerUtils();
    const editor = document.createElement('div');
    editor.className = 'markers-item-editor';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'markers-edit-field';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = MAWE_I18N.t('ui.name');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = marker.name || '';
    nameInput.maxLength = utils.MARKER_NAME_MAX_LENGTH;
    nameInput.placeholder = `${markerUtils().markerKind(marker) === 'region' ? '区段' : '标记'}名称`;
    nameInput.addEventListener('change', () => {
      markerEditing.updateMarkerFields(marker.id, { name: nameInput.value });
    });
    nameLabel.append(nameSpan, nameInput);

    const colorRow = document.createElement('div');
    colorRow.className = 'markers-color-row';
    const colorCaption = document.createElement('span');
    colorCaption.className = 'markers-color-caption';
    colorCaption.textContent = MAWE_I18N.t('ui.colors');
    colorRow.appendChild(colorCaption);
    const swatches = document.createElement('div');
    swatches.className = 'markers-color-swatches';
    const currentColor = utils.normalizeMarkerColor(marker.color);
    for (const preset of utils.MARKER_PRESET_COLORS) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = `markers-color-swatch${preset === currentColor ? ' active' : ''}`;
      swatch.style.setProperty('--marker-color', preset);
      swatch.title = utils.markerPresetColorLabel(preset) || preset;
      swatch.setAttribute('aria-label', `使用颜色 ${swatch.title}`);
      swatch.addEventListener('click', () => {
        markerEditing.updateMarkerFields(marker.id, { color: preset });
      });
      swatches.appendChild(swatch);
    }
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'markers-edit-hex';
    hexInput.value = currentColor;
    hexInput.maxLength = 7;
    hexInput.spellcheck = false;
    hexInput.placeholder = '#RRGGBB';
    hexInput.title = MAWE_I18N.t('ui.custom.color.hex');
    hexInput.addEventListener('change', () => {
      const normalized = utils.normalizeMarkerColor(hexInput.value, '');
      if (!normalized) {
        MaweHint.flashHint(MAWE_I18N.t('ui.invalid.color.use.a.hexadecimal.value.in.rrggbb.format'), 'warning');
        hexInput.value = utils.normalizeMarkerColor(marker.color);
        return;
      }
      markerEditing.updateMarkerFields(marker.id, { color: normalized });
    });
    const customColor = document.createElement('div');
    customColor.className = 'markers-custom-color';
    const customCaption = document.createElement('label');
    customCaption.className = 'markers-color-caption';
    customCaption.textContent = MAWE_I18N.t('ui.custom');
    hexInput.id = `markers-color-hex-${marker.id}`;
    customCaption.htmlFor = hexInput.id;
    const colorPicker = document.createElement('input');
    colorPicker.type = 'color';
    colorPicker.className = 'markers-color-picker';
    colorPicker.value = currentColor;
    colorPicker.setAttribute('aria-label', MAWE_I18N.t('ui.custom.color'));
    colorPicker.addEventListener('input', () => {
      hexInput.value = colorPicker.value;
    });
    colorPicker.addEventListener('change', () => {
      markerEditing.updateMarkerFields(marker.id, { color: colorPicker.value });
    });
    customColor.append(customCaption, hexInput, colorPicker);
    colorRow.append(swatches, customColor);

    const noteLabel = document.createElement('label');
    noteLabel.className = 'markers-edit-field';
    const noteSpan = document.createElement('span');
    noteSpan.textContent = MAWE_I18N.t('ui.note');
    const noteInput = document.createElement('textarea');
    noteInput.rows = 2;
    noteInput.maxLength = utils.MARKER_NOTE_MAX_LENGTH;
    noteInput.value = marker.note || '';
    noteInput.placeholder = MAWE_I18N.t('ui.optional.note');
    noteInput.addEventListener('change', () => {
      markerEditing.updateMarkerFields(marker.id, { note: noteInput.value });
    });
    noteLabel.append(noteSpan, noteInput);

    const timeRow = document.createElement('div');
    timeRow.className = 'markers-time-row';
    const startLabel = document.createElement('label');
    startLabel.className = 'markers-time-field';
    const startSpan = document.createElement('span');
    startSpan.textContent = MAWE_I18N.t('ui.start.ms');
    const startInput = document.createElement('input');
    startInput.type = 'number';
    startInput.min = '0';
    startInput.step = '1';
    startInput.inputMode = 'numeric';
    startInput.value = String(marker.start);
    startInput.addEventListener('change', () => {
      const value = Number(startInput.value);
      if (!Number.isFinite(value) || value < 0) {
        MaweHint.flashHint(MAWE_I18N.t('ui.the.start.must.be.a.nonnegative.whole.number.of'), 'warning');
        startInput.value = String(marker.start);
        return;
      }
      markerEditing.updateMarkerFields(marker.id, { start: value });
    });
    startLabel.append(startSpan, startInput);
    const endLabel = document.createElement('label');
    endLabel.className = 'markers-time-field';
    const endSpan = document.createElement('span');
    endSpan.textContent = MAWE_I18N.t('ui.end.ms');
    const endInput = document.createElement('input');
    endInput.type = 'number';
    endInput.min = '0';
    endInput.step = '1';
    endInput.inputMode = 'numeric';
    endInput.placeholder = MAWE_I18N.t('ui.point.marker');
    if (marker.end != null) endInput.value = String(marker.end);
    endInput.addEventListener('change', () => {
      const raw = endInput.value.trim();
      if (!raw) {
        markerEditing.updateMarkerFields(marker.id, { end: null });
        return;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        MaweHint.flashHint(MAWE_I18N.t('ui.the.end.must.be.a.positive.whole.number.of'), 'warning');
        endInput.value = marker.end != null ? String(marker.end) : '';
        return;
      }
      markerEditing.updateMarkerFields(marker.id, { end: value });
    });
    endLabel.append(endSpan, endInput);
    // 时长与终点双向联动：时长 = 终点 - 起点；改时长即改终点。
    const durationLabel = document.createElement('label');
    durationLabel.className = 'markers-time-field';
    const durationSpan = document.createElement('span');
    durationSpan.textContent = MAWE_I18N.t('ui.duration.ms');
    const durationInput = document.createElement('input');
    durationInput.type = 'number';
    durationInput.min = '1';
    durationInput.step = '1';
    durationInput.inputMode = 'numeric';
    durationInput.placeholder = MAWE_I18N.t('ui.point.marker');
    if (marker.end != null) durationInput.value = String(marker.end - marker.start);
    durationInput.addEventListener('change', () => {
      const raw = durationInput.value.trim();
      if (!raw) {
        markerEditing.updateMarkerFields(marker.id, { end: null });
        return;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 1) {
        MaweHint.flashHint(MAWE_I18N.t('ui.duration.must.be.a.whole.number.of.milliseconds.of'), 'warning');
        durationInput.value = marker.end != null ? String(marker.end - marker.start) : '';
        return;
      }
      markerEditing.updateMarkerFields(marker.id, { end: marker.start + Math.round(value) });
    });
    durationLabel.append(durationSpan, durationInput);
    timeRow.append(startLabel, endLabel, durationLabel);

    const actions = document.createElement('div');
    actions.className = 'markers-item-actions';
    const reviewActions = document.createElement('div');
    reviewActions.className = 'markers-review-actions';
    // 复核三态 toggle（左下角）：无 → 待复核 → 已确认 → 无；每次点击进撤销历史。
    const reviewToggle = document.createElement('button');
    reviewToggle.type = 'button';
    reviewToggle.className = `markers-review-toggle${marker.review ? ' has-review' : ''}${marker.review?.status === 'pending' ? ' pending' : ''}${marker.review?.status === 'confirmed' ? ' confirmed' : ''}`;
    // 资格可在 gap history 恢复时变化；保持控件身份，刷新时不重建编辑卡片。
    reviewToggle.dataset.aiCleanupReviewStatus = marker.id;
    reviewToggle.textContent = utils.markerReviewStatusLabel(marker);
    if (marker.review?.reason) {
      reviewToggle.title = marker.review.reason;
      reviewToggle.dataset.markerProjectReason = 'true';
    }
    reviewToggle.addEventListener('click', () => {
      markerEditing.updateMarkerFields(marker.id, { review: utils.nextMarkerReviewStatus(marker) });
    });
    updateAiCleanupReviewStatusButton(reviewToggle, marker);
    reviewActions.appendChild(reviewToggle);
    const muteButton = createAiCleanupReviewMuteButton(marker.id);
    reviewActions.appendChild(muteButton);
    actions.appendChild(reviewActions);
    const locateButton = document.createElement('button');
    locateButton.type = 'button';
    locateButton.textContent = MAWE_I18N.t('ui.seek.and.listen');
    locateButton.addEventListener('click', () => {
      // 区段到终点暂停；单点从标记位置播放，列表项 / 波形点击仍只定位。
      if (markerEditing.locateMarker(marker.id, { play: true })) {
        MaweHint.flashHint(`已定位到 ${formatMarkerTime(marker.start)} 并播放`, 'success');
      }
    });
    actions.appendChild(locateButton);
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'danger';
    deleteButton.textContent = MAWE_I18N.t('ui.delete');
    deleteButton.addEventListener('click', () => markerEditing.deleteMarker(marker.id));
    actions.appendChild(deleteButton);

    editor.append(nameLabel, colorRow, noteLabel, timeRow, actions);
    // 记录各控件展开时的初值：点「完成」时只提交真正改过的字段。
    editor.querySelectorAll('input, textarea').forEach((control) => {
      /** @type {HTMLElement} */ (control).dataset.editorInit = /** @type {HTMLInputElement} */ (control).value;
    });
    return editor;
  }


  // 「完成」收尾：把尚未触发 change 的已改输入先提交（pointerdown 阻止了
  // 焦点转移，blur→change 不会发生）。只派发值有变化的控件，避免同值提交
  // 污染撤销历史。
  function flushMarkerEditor(item) {
    const editor = item.querySelector('.markers-item-editor');
    if (!editor) return;
    editor.querySelectorAll('input, textarea').forEach((control) => {
      if (control.value === (control.dataset.editorInit ?? control.value)) return;
      control.dispatchEvent(new Event('change'));
    });
  }


  function buildMarkerItem(marker) {
    const utils = markerUtils();
    const isRegion = utils.markerKind(marker) === 'region';
    const item = document.createElement('div');
    item.className = `markers-item ${isRegion ? 'kind-region' : 'kind-marker'}${marker.id === selectedMarkerId ? ' selected' : ''}`;
    item.dataset.markerId = marker.id;
    if (batchMode) item.classList.add('batch-mode');

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'markers-item-main';
    const checkbox = batchMode ? document.createElement('input') : null;
    if (checkbox) {
      checkbox.type = 'checkbox';
      checkbox.className = 'markers-item-checkbox';
      checkbox.checked = checkedMarkerIds.has(marker.id);
      checkbox.setAttribute('aria-label', MAWE_I18N.t('ui.select.this.marker.or.region'));
      item.classList.toggle('checked', checkbox.checked);
      main.setAttribute('aria-pressed', String(checkbox.checked));
      // Update only this row and the controls so keyboard focus survives a check.
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) checkedMarkerIds.add(marker.id);
        else checkedMarkerIds.delete(marker.id);
        item.classList.toggle('checked', checkbox.checked);
        main.setAttribute('aria-pressed', String(checkbox.checked));
        renderBatchActions();
      });
      item.appendChild(checkbox);
    }
    main.title = isRegion
      ? `区段 ${formatMarkerTime(marker.start)} → ${formatMarkerTime(marker.end)}`
      : `标记 ${formatMarkerTime(marker.start)}`;

    const swatch = document.createElement('span');
    swatch.className = 'markers-color-swatch static';
    swatch.style.setProperty('--marker-color', utils.normalizeMarkerColor(marker.color));

    const title = document.createElement('span');
    title.className = 'markers-item-title';
    if (marker.name) {
      appendSearchHighlightedText(title, marker.name);
      title.dataset.markerProjectContent = 'true';
    } else {
      title.textContent = isRegion ? MAWE_I18N.t('ui.region') : MAWE_I18N.t('ui.marker');
    }

    const time = document.createElement('span');
    time.className = 'markers-item-time';
    time.textContent = isRegion
      ? `${formatMarkerTime(marker.start)} → ${formatMarkerTime(marker.end)}`
      : formatMarkerTime(marker.start);

    main.append(swatch, title, time);
    const badge = buildReviewBadge(marker);
    if (badge) main.appendChild(badge);
    // 点击列表项：仅选中高亮 + 定位试听；编辑框由右侧「编辑」按钮展开。
    main.addEventListener('click', () => {
      if (checkbox) {
        checkbox.checked = !checkbox.checked;
        checkbox.dispatchEvent(new Event('change'));
        return;
      }
      selectedMarkerId = marker.id;
      render();
      markerEditing.locateMarker(marker.id);
    });
    // 双击列表项 = 展开 / 收起编辑框（等同「编辑」按钮）。
    main.addEventListener('dblclick', (event) => {
      event.preventDefault();
      if (batchMode) return;
      selectedMarkerId = marker.id;
      editingMarkerId = editingMarkerId === marker.id ? null : marker.id;
      render();
    });
    item.appendChild(main);

    const editButton = document.createElement('button');
    editButton.type = 'button';
    const isEditing = marker.id === editingMarkerId;
    editButton.className = `markers-item-edit${isEditing ? ' active' : ''}`;
    editButton.textContent = isEditing ? MAWE_I18N.t('ui.done.2') : MAWE_I18N.t('ui.edit');
    editButton.title = isEditing ? MAWE_I18N.t('ui.done.2') : MAWE_I18N.t('ui.edit.this.marker.name.color.note.time.and.review');
    editButton.setAttribute('aria-label', isEditing ? MAWE_I18N.t('ui.done.2') : `编辑 ${marker.name || (isRegion ? '区段' : '标记')}`);
    // 阻止焦点转移：否则编辑输入的 blur→change→全量重渲染会先摘掉本按钮，
    // 用户要点两次「完成」才能收起编辑框。
    editButton.addEventListener('pointerdown', (event) => {
      if (isEditing) event.preventDefault();
    });
    editButton.addEventListener('click', () => {
      if (isEditing) flushMarkerEditor(item);
      selectedMarkerId = marker.id;
      editingMarkerId = editingMarkerId === marker.id ? null : marker.id;
      render();
    });
    if (!batchMode) item.appendChild(editButton);

    // 勾选「显示备注」只为有备注的标记追加内容；空备注不留「-」占位。
    const noteText = marker.note?.trim();
    if (showNotesToggle?.checked && noteText) {
      const note = document.createElement('div');
      note.className = 'markers-item-note';
      note.dataset.markerProjectContent = 'true';
      appendSearchHighlightedText(note, marker.note);
      item.appendChild(note);
    }
    if (!batchMode && marker.id === editingMarkerId) item.appendChild(buildMarkerEditor(marker));
    return item;
  }


  function render() {
    if (!MaweDom.markersList) return;
    const markers = markerEditing.getMarkers();
    syncColorFilterOptions(markers);
    const visible = filteredMarkers();
    const visibleIds = new Set(visible.map(marker => marker.id));
    for (const id of checkedMarkerIds) {
      if (!visibleIds.has(id)) checkedMarkerIds.delete(id);
    }
    renderBatchActions(visible);
    renderSummary(markers, visible);
    if (selectedMarkerId && !markers.some((marker) => marker.id === selectedMarkerId)) {
      selectedMarkerId = null;
    } else if (selectedMarkerId && !visible.some((marker) => marker.id === selectedMarkerId)) {
      selectedMarkerId = null;
    }
    if (editingMarkerId && !markers.some((marker) => marker.id === editingMarkerId)) {
      editingMarkerId = null;
    } else if (editingMarkerId && !visible.some((marker) => marker.id === editingMarkerId)) {
      editingMarkerId = null;
    }
    const list = MaweDom.markersList;
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    if (!markers.length) {
      const empty = document.createElement('div');
      empty.className = 'markers-empty';
      empty.textContent = MAWE_I18N.t('ui.no.markers.yet.double.click.empty.space.in.the');
      list.appendChild(empty);
      return;
    }
    if (!visible.length) {
      const noMatch = document.createElement('div');
      noMatch.className = 'markers-empty';
      noMatch.textContent = MAWE_I18N.t('ui.no.markers.match.the.current.search.or.filters');
      list.appendChild(noMatch);
      return;
    }
    for (const marker of visible) list.appendChild(buildMarkerItem(marker));
    list.scrollTop = scrollTop;
  }


  // 工具窗控制器：复用浮动面板工厂（层级栈、拖动、位置持久化、Esc、工具栏按钮 active 态）。
  const panelController = MaweFloatingPanel?.createFloatingPanel?.({
    panel: MaweDom.markersPanel,
    dragHandle: MaweDom.markersDragHandle,
    manageButton: MaweDom.markersManageButton,
    anchorButton: MaweDom.markersManageButton,
    positionKey: MaweDom.MARKERS_PANEL_POSITION_KEY,
    onOpen: render,
  }) || { open() {}, close() {}, toggle() {}, isOpen: () => false };

  // 打开时先渲染，避免显示陈旧列表。
  function openPanel() {
    render();
    panelController.open();
  }

  function closePanel() {
    panelController.close();
  }

  function togglePanel() {
    panelController.toggle();
  }

  function isOpen() {
    return panelController.isOpen();
  }

  // 供 AI 复核流等外部入口使用：打开管理窗并选中定位指定标记。
  function openAndLocate(markerId) {
    selectedMarkerId = markerId;
    openPanel();
    markerEditing.locateMarker(markerId);
  }


  // 输入与过滤控件：change/input 即时生效（过滤不进工程数据，不推撤销）。
  MaweDom.markersSearchInput?.addEventListener('input', () => {
    filter.query = MaweDom.markersSearchInput.value || '';
    render();
  });
  MaweDom.markersFilterKind?.addEventListener('change', () => {
    filter.kind = MaweDom.markersFilterKind.value || 'all';
    render();
  });
  MaweDom.markersFilterColor?.addEventListener('change', () => {
    filter.color = MaweDom.markersFilterColor.value || 'all';
    render();
  });
  MaweDom.markersFilterReview?.addEventListener('change', () => {
    filter.review = MaweDom.markersFilterReview.value || 'all';
    render();
  });
  showNotesToggle?.addEventListener('change', render);
  MaweDom.markersAddCurrentButton?.addEventListener('click', () => {
    markerEditing.addMarkerAtCurrentTime();
  });
  MaweDom.markersBatchSelectButton?.addEventListener('click', () => {
    batchMode = !batchMode;
    checkedMarkerIds.clear();
    editingMarkerId = null;
    render();
  });
  MaweDom.markersSelectAllButton?.addEventListener('click', () => {
    const visible = filteredMarkers();
    const allSelected = visible.length && visible.every(marker => checkedMarkerIds.has(marker.id));
    checkedMarkerIds.clear();
    if (!allSelected) visible.forEach(marker => checkedMarkerIds.add(marker.id));
    render();
  });
  MaweDom.markersDeleteSelectedButton?.addEventListener('click', () => {
    if (!batchMode) return;
    const ids = filteredMarkers().filter(marker => checkedMarkerIds.has(marker.id)).map(marker => marker.id);
    markerEditing.deleteMarkers(ids);
    checkedMarkerIds.clear();
    render();
  });

  MaweMarkersPanel = Object.freeze({
    render,
    openPanel,
    closePanel,
    togglePanel,
    isOpen,
    openAndLocate,
    resetSelection,
    refreshAiCleanupReviewMuteButtons,
    createAiCleanupReviewMuteButton,
    updateAiCleanupReviewMuteButton,
    updateAiCleanupReviewStatusButton,
    getSelectedMarkerId: () => selectedMarkerId,
  });

  document.addEventListener('mawe:languagechange', refreshAiCleanupReviewMuteButtons);
}

export function resetSelection(...args) { return MaweMarkersPanel?.resetSelection?.(...args); }
export function refreshAiCleanupReviewMuteButtons(...args) { return MaweMarkersPanel?.refreshAiCleanupReviewMuteButtons?.(...args); }
