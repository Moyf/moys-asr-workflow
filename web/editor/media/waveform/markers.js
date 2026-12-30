// waveform-markers: 每个可见波形行顶部的通用 Marker / Region 轨道。
// 轨道与字幕块、静音空隙的手势完全分离：双击空白 = 添加单点 Marker，
// 横向拖动 = 拖出 Region，拖旗标/条身 = 移动，拖条身两端 = 调整边界。
// 移动和调整边界沿用字幕的横向位移换算，可越过起始行边缘；创建区段
// 按指针所在行换算，支持视口边缘自动滚动。预览裁剪到可见行。
// 数据变更不在这里发生：拖动只更新 DOM 预览，提交经 options 回调进入
// MaweMarkerEditing（撤销/重做与保存状态统一在那一层处理）。
import { MaweMarkerEditing } from '../../markers/editor-marker-editing.js';
import { MaweMarkersPanel } from '../../markers/editor-markers-panel.js';
import { MaweSettings } from '../../state/editor-settings.js';
import { AsrEditorUtils } from '../../../shared/editor-utils.js';
import { MAWE_I18N } from '../../../shared/editor-i18n.js';
export function createWaveformModule(dependencies) {
  'use strict';
  const { clamp, roundMs } = dependencies;

  const MARKER_DRAG_THRESHOLD_PX = 4;
  const MARKER_EDGE_SCROLL_PX = 36;
  const MARKER_EDGE_SCROLL_STEP_PX = 12;
  // 不足此跨度的拖动不预览、不创建区段；单点由双击添加。
  const MARKER_REGION_MIN_SPAN_MS = 150;

  function markerEditingEnabled() {
    return MaweMarkerEditing?.isEditingEnabled?.()
      ?? (MaweSettings.EDITOR_SETTINGS.markerEditingEnabled === true);
  }

  // 纯函数：按 clientY 挑选指针所在行（含行间隙时取最近行）。
  // rows 是 [{top, bottom, startMs, endMs}] 的普通对象，便于单测。
  function pickMarkerRow(rows, clientY) {
    let nearest = null;
    let nearestDistance = Infinity;
    for (const row of rows || []) {
      if (!row) continue;
      if (clientY >= row.top && clientY <= row.bottom) return row;
      const distance = clientY < row.top ? row.top - clientY : clientY - row.bottom;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = row;
      }
    }
    return nearest;
  }

  // 纯函数：行几何 + clientX -> 行内时间（毫秒），钳制到该行范围。
  function markerRowTimeMs(geometry, clientX) {
    const width = Math.max(1, Number(geometry?.width) || 0);
    const ratio = clamp((clientX - Number(geometry?.left) || 0) / width, 0, 1);
    const startMs = Number(geometry?.startMs);
    const endMs = Number(geometry?.endMs);
    return startMs + ratio * (endMs - startMs);
  }

  class WaveformMethods {

    /** @this {import('./waveform-types.js').WaveformInstance} */
    getMarkers() {
      return this.options.getMarkers?.() || [];
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    appendMarkerTrack(row, startMs, endMs) {
      // 新建或重绘行也遵守开关，避免透明轨道截获关闭状态下的字幕手势。
      if (!markerEditingEnabled()) return;
      const markers = this.getMarkers();
      // 行时间标签是否需要给标记轨道让位：仅当该行可见范围内确有标记时下移。
      const hasVisibleMarkers = markers.some((marker) => AsrEditorUtils.markerVisibleRange(marker, startMs, endMs));
      row.classList.toggle('waveform-row-has-markers', hasVisibleMarkers);
      // 启用标记编辑就始终渲染轨道（即使还没有任何标记）：
      // 空轨道也要能双击添加 / 拖出 Region，而不是等第一个标记出现才显示。
      const track = document.createElement('div');
      track.className = 'waveform-marker-track';
      const pointTime = event => Math.min(roundMs(this.markerPointerTimeMs(event)), Math.ceil(endMs) - 1);
      const preview = document.createElement('div');
      preview.className = 'waveform-marker-item point marker-add-preview';
      preview.setAttribute('aria-hidden', 'true');
      const shape = document.createElement('span');
      shape.className = 'waveform-marker-point-shape';
      const label = document.createElement('span');
      label.textContent = MAWE_I18N.t('ui.add.double.click');
      preview.append(shape, label);
      track.addEventListener('pointermove', event => {
        if (event.target !== track || event.buttons || this.markerDrag || this.markerCreateDrag || !markerEditingEnabled()) {
          preview.remove();
          return;
        }
        const time = pointTime(event);
        preview.style.left = `${100 * (time - startMs) / Math.max(1, endMs - startMs)}%`;
        if (!preview.isConnected) track.appendChild(preview);
        const right = Math.min(track.getBoundingClientRect().right, this.scroll.getBoundingClientRect().right);
        label.classList.toggle('before-point', event.clientX + label.offsetWidth + 14 > right);
      });
      track.addEventListener('pointerleave', () => preview.remove());
      track.addEventListener('pointerdown', () => preview.remove(), true);
      track.addEventListener('pointerdown', (event) => {
        // 只有轨道空白区才进入创建区段的拖动流程；已有标记元素
        // 会自行 stopPropagation，不会走到这里。
        if (event.button !== 0 || event.target !== track) return;
        this.beginMarkerCreateDrag(event, row);
      });
      track.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.button !== 0 || event.target !== track || !markerEditingEnabled()) return;
        // Keep a point at the right edge inside the clicked row's visible range.
        const time = pointTime(event);
        const marker = this.options.onMarkerAdd?.(time);
        if (!marker) return;
        // Adding the marker refreshes the track synchronously.
        const anchor = row.querySelector(`[data-marker-id="${CSS.escape(marker.id)}"]`);
        if (anchor) this.openMarkerQuickEdit(marker.id, anchor);
      });
      track.addEventListener('contextmenu', (event) => {
        if (event.target !== track) return;
        event.preventDefault();
        event.stopPropagation();
      });
      for (const marker of markers) {
        this.appendMarkerElement(track, row, marker, startMs, endMs);
      }
      row.appendChild(track);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    appendMarkerElement(track, row, marker, startMs, endMs) {
      const visible = AsrEditorUtils.markerVisibleRange(marker, startMs, endMs);
      if (!visible) return;
      const isRegion = AsrEditorUtils.markerKind(marker) === 'region';
      const element = document.createElement('div');
      element.className = `waveform-marker-item ${isRegion ? 'region' : 'point'}`;
      element.dataset.markerId = marker.id;
      element.style.setProperty('--marker-color', marker.color || '#3e63dd');
      const duration = Math.max(1, endMs - startMs);
      const left = ((visible.start - startMs) / duration) * 100;
      const widthPercent = Math.max(
        AsrEditorUtils.MARKER_MIN_VISIBLE_PERCENT,
        ((visible.end - visible.start) / duration) * 100,
      );
      element.style.left = `${left}%`;
      element.style.width = isRegion ? `${widthPercent}%` : '8px';
      if (!isRegion) {
        const shape = document.createElement('span');
        shape.className = 'waveform-marker-point-shape';
        shape.setAttribute('aria-hidden', 'true');
        element.appendChild(shape);
      }
      const timeLabel = isRegion
        ? `${marker.start} → ${marker.end}`
        : String(marker.start);
      const kindLabel = (isRegion ? MAWE_I18N.t('ui.region') : MAWE_I18N.t('ui.marker'));
      element.title = `${marker.name || kindLabel} · ${timeLabel}${marker.note ? `\n${marker.note}` : ''}`;
      element.setAttribute('aria-label', element.title);
      element.dataset.markerProjectReason = 'true';
      if (marker.review?.status === 'pending') element.classList.add('review-pending');
      if (marker.review?.status === 'confirmed') element.classList.add('review-confirmed');
      if (marker.name) {
        const label = document.createElement('span');
        label.className = 'waveform-marker-label';
        label.textContent = marker.name;
        label.dataset.markerProjectContent = 'true';
        element.appendChild(label);
      }
      if (isRegion) {
        if (marker.start >= startMs) {
          const leftHandle = document.createElement('span');
          leftHandle.className = 'waveform-marker-handle left';
          leftHandle.title = MAWE_I18N.t('ui.drag.to.adjust.region.start');
          element.appendChild(leftHandle);
        }
        if (marker.end <= endMs) {
          const rightHandle = document.createElement('span');
          rightHandle.className = 'waveform-marker-handle right';
          rightHandle.title = MAWE_I18N.t('ui.drag.to.adjust.region.end');
          element.appendChild(rightHandle);
        }
      }
      element.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const handle = (/** @type {Element | null} */ ((/** @type {HTMLElement} */ (event.target)).closest('.waveform-marker-handle')));
        const mode = handle
          ? (handle.classList.contains('left') ? 'resize-start' : 'resize-end')
          : 'move';
        this.beginMarkerDrag(event, marker.id, row, mode);
      });
      element.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.openMarkerQuickEdit(marker.id, element);
      });
      element.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 右键等同双击：直接打开标记编辑小弹窗。
        this.openMarkerQuickEdit(marker.id, element);
      });
      track.appendChild(element);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    refreshMarkerOverlay() {
      if (!this.renderedRows.length) return;
      // 标记编辑未启用时不渲染标记轨道（工具栏 🔖 / 项目设置镜像控制）。
      if (!markerEditingEnabled()) {
        const drag = this.markerDrag || this.markerCreateDrag;
        if (drag) this.endMarkerDrag({ pointerId: drag.pointerId, type: 'pointercancel' });
        this.content.querySelectorAll('.waveform-marker-track').forEach((element) => element.remove());
        this.content.querySelectorAll('.waveform-row.waveform-row-has-markers').forEach((row) => {
          row.classList.remove('waveform-row-has-markers');
        });
        return;
      }
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-marker-track'))).forEach((element) => element.remove());
      (/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row'))).forEach((row) => {
        this.appendMarkerTrack(row, Number(row.dataset.startMs), Number(row.dataset.endMs));
      });
    }


    // 双击 marker 弹出的小型编辑浮层：名称 / 颜色 / 复核三态。
    // 浮层挂载在滚动内容层（随内容滚动），点击浮层以外或 Esc 沿原有
    // 语义关闭；名称框内裸 Enter 明确提交并关闭。数据变更经
    // options.onMarkerQuickEditFields 进入 MaweMarkerEditing。
    /** @this {import('./waveform-types.js').WaveformInstance} */
    openMarkerQuickEdit(markerId, anchorElement) {
      const utils = AsrEditorUtils;
      const marker = this.getMarkers().find((candidate) => candidate?.id === markerId);
      if (!marker) return;
      this.closeMarkerQuickEdit();
      const popup = document.createElement('div');
      popup.className = 'waveform-marker-quick-edit';
      const projectEpoch = this.options.getProjectEpoch?.();
      let session;
      const current = () => this.markerQuickEdit === session && session?.active === true
        && this.options.getProjectEpoch?.() === projectEpoch;

      const nameField = document.createElement('label');
      nameField.className = 'markers-edit-field';
      const nameCaption = document.createElement('span');
      nameCaption.textContent = MAWE_I18N.t('ui.name');
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.value = marker.name || '';
      nameInput.maxLength = utils.MARKER_NAME_MAX_LENGTH;
      nameInput.placeholder = utils.markerKind(marker) === 'region' ? MAWE_I18N.t('ui.region.name') : MAWE_I18N.t('ui.marker.name');
      // change 提交保持原有语义（blur 或浏览器在移除输入框时触发 change
      // 都走这里）；命名以便 Enter 路径提交后摘除，避免重复提交。
      let savedName = nameInput.value;
      const hasPendingName = () => current() && nameInput.value !== savedName
        && this.getMarkers().some(item => item?.id === markerId && (item.name || '') !== nameInput.value);
      const commitName = () => {
        if (!hasPendingName()) return;
        const value = nameInput.value;
        this.options.onMarkerQuickEditFields?.(markerId, { name: value });
        savedName = value;
      };
      nameInput.addEventListener('change', commitName);
      nameInput.addEventListener('keydown', (keyEvent) => {
        if (!current()) return;
        // 输入法组词期间（isComposing / keyCode 229）Enter 是确认候选词：
        // 交给输入法原生处理，不提交也不关浮层。
        if (keyEvent.isComposing || keyEvent.keyCode === 229) return;
        // 名称框内裸 Enter 明确提交并关闭（与字幕快速编辑气泡的字词
        // Enter 保存一致）；修饰键组合以及 Esc / 点击外部等其它关闭路径
        // 保持原语义，不经此处理。
        if (keyEvent.key !== 'Enter' || keyEvent.shiftKey || keyEvent.ctrlKey
          || keyEvent.metaKey || keyEvent.altKey) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        // preventDefault 取消了 Enter 的原生 change 提交，这里显式提交
        // 一次（值与当前数据一致时不进命令层）；先摘掉 change 监听，关闭
        // 移除输入框时浏览器可能重放的 change 不会再提交。
        nameInput.removeEventListener('change', commitName);
        commitName();
        if (current()) this.closeMarkerQuickEdit();
      });
      nameField.append(nameCaption, nameInput);

      const swatches = document.createElement('div');
      swatches.className = 'markers-color-swatches';
      for (const preset of utils.MARKER_PRESET_COLORS) {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.className = 'markers-color-swatch';
        swatch.dataset.color = preset;
        swatch.style.setProperty('--marker-color', preset);
        swatch.title = utils.markerPresetColorLabel(preset) || preset;
        swatch.setAttribute('aria-label', `使用颜色 ${swatch.title}`);
        swatch.addEventListener('click', () => {
          if (!current()) return;
          this.options.onMarkerQuickEditFields?.(markerId, { color: preset });
          if (current()) this.syncMarkerQuickEdit();
        });
        swatches.appendChild(swatch);
      }

      const reviewToggle = document.createElement('button');
      reviewToggle.type = 'button';
      reviewToggle.className = 'markers-review-toggle';
      reviewToggle.addEventListener('click', () => {
        if (!current()) return;
        const latest = this.getMarkers().find((candidate) => candidate?.id === markerId);
        if (!latest) {
          this.closeMarkerQuickEdit();
          return;
        }
        this.options.onMarkerQuickEditFields?.(markerId, { review: utils.nextMarkerReviewStatus(latest) });
        if (current()) this.syncMarkerQuickEdit();
      });

      // 底部行：复核三态在左，删除在右（样式与编辑卡的操作行一致）。
      const actionsRow = document.createElement('div');
      actionsRow.className = 'markers-item-actions';
      actionsRow.appendChild(reviewToggle);
      const muteButton = MaweMarkersPanel?.createAiCleanupReviewMuteButton?.(markerId, current);
      if (muteButton) actionsRow.appendChild(muteButton);
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'danger';
      deleteButton.textContent = MAWE_I18N.t('ui.delete');
      deleteButton.addEventListener('click', () => {
        if (!current()) return;
        this.options.onMarkerQuickEditDelete?.(markerId);
        if (current()) this.closeMarkerQuickEdit();
      });
      actionsRow.appendChild(deleteButton);

      popup.append(nameField, swatches, actionsRow);
      this.content.appendChild(popup);
      const contentRect = this.content.getBoundingClientRect();
      const anchorRect = anchorElement.getBoundingClientRect();
      // Keep the anchor in content coordinates: the marker DOM can be replaced on redraw.
      const anchor = { left: anchorRect.left - contentRect.left, top: anchorRect.top - contentRect.top,
        height: anchorRect.height };
      // State changes and deferred translations can both change the popup's intrinsic size.
      const resizeObserver = new ResizeObserver(() => {
        if (!current()) return;
        if (popup.isConnected) this.positionMarkerQuickEdit();
        else this.closeMarkerQuickEdit();
      });
      session = { markerId, element: popup, anchor, resizeObserver, active: true, hasPendingName, commitName };
      this.markerQuickEdit = session;
      this.syncMarkerQuickEdit();
      this.positionMarkerQuickEdit();
      resizeObserver.observe(popup);

      this._markerQuickEditOutside = (event) => {
        if (!current()) return;
        if (popup.contains(event.target)) return;
        this.closeMarkerQuickEdit();
      };
      this._markerQuickEditKey = (event) => {
        if (!current()) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          this.closeMarkerQuickEdit();
        }
      };
      document.addEventListener('pointerdown', this._markerQuickEditOutside, true);
      document.addEventListener('keydown', this._markerQuickEditKey, true);
      nameInput.focus({ preventScroll: true });
    }


    // 打开时 / 每次数据变更后同步浮层的动态状态（激活色、复核按钮文案）。
    /** @this {import('./waveform-types.js').WaveformInstance} */
    syncMarkerQuickEdit() {
      const popup = this.markerQuickEdit?.element;
      if (!popup || !popup.isConnected) return;
      const utils = AsrEditorUtils;
      const marker = this.getMarkers().find((candidate) => candidate?.id === this.markerQuickEdit.markerId);
      if (!marker) {
        this.closeMarkerQuickEdit();
        return;
      }
      const currentColor = utils.normalizeMarkerColor(marker.color);
      (/** @type {NodeListOf<HTMLElement>} */ (popup.querySelectorAll('.markers-color-swatch'))).forEach((swatch) => {
        swatch.classList.toggle('active', swatch.dataset.color === currentColor);
      });
      const reviewToggle = (/** @type {HTMLElement} */ (popup.querySelector('.markers-review-toggle')));
      if (reviewToggle) {
        const updateReviewStatus = MaweMarkersPanel?.updateAiCleanupReviewStatusButton;
        if (typeof updateReviewStatus === 'function') updateReviewStatus(reviewToggle, marker);
        else {
          // 管理面板模块未加载时保留普通标记的复核状态呈现。
          reviewToggle.textContent = utils.markerReviewStatusLabel(marker);
          reviewToggle.classList.toggle('has-review', Boolean(marker.review));
          reviewToggle.classList.toggle('pending', marker.review?.status === 'pending');
          reviewToggle.classList.toggle('confirmed', marker.review?.status === 'confirmed');
          if (marker.review?.reason) {
            reviewToggle.title = marker.review.reason;
            reviewToggle.dataset.markerProjectReason = 'true';
          } else {
            reviewToggle.title = '';
            delete reviewToggle.dataset.markerProjectReason;
          }
        }
      }
      const muteButton = /** @type {HTMLElement|null} */ (popup.querySelector('[data-ai-cleanup-review-mute]'));
      if (muteButton) MaweMarkersPanel?.updateAiCleanupReviewMuteButton?.(muteButton, marker.id);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    positionMarkerQuickEdit() {
      if (!this.markerQuickEdit?.element.isConnected) return;
      const { element: popup, anchor } = this.markerQuickEdit;
      const popupWidth = popup.offsetWidth || 208;
      const popupHeight = popup.offsetHeight || 120;
      const maxLeft = Math.max(0, this.content.clientWidth - popupWidth - 4);
      const maxTop = Math.max(0, this.content.clientHeight - popupHeight - 4);
      popup.style.left = `${Math.min(Math.max(4, anchor.left - 8), maxLeft)}px`;
      // 默认浮层在标记上方；贴着可视区顶部时放到下方。
      const aboveTop = anchor.top - popupHeight - 8;
      popup.style.top = `${Math.min(Math.max(4, aboveTop >= 4 ? aboveTop : anchor.top + anchor.height + 8), maxTop)}px`;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    closeMarkerQuickEdit({ discard = false } = {}) {
      const session = this.markerQuickEdit;
      if (!session) return;
      // A discarded editor must be invalid before removal can cause blur/change.
      if (discard) session.active = false;
      if (this._markerQuickEditOutside) {
        document.removeEventListener('pointerdown', this._markerQuickEditOutside, true);
        this._markerQuickEditOutside = null;
      }
      if (this._markerQuickEditKey) {
        document.removeEventListener('keydown', this._markerQuickEditKey, true);
        this._markerQuickEditKey = null;
      }
      session.resizeObserver.disconnect();
      session.element.remove();
      session.active = false;
      if (this.markerQuickEdit === session) this.markerQuickEdit = null;
    }

    /** @this {import('./waveform-types.js').WaveformInstance} */
    discardMarkerQuickEdit() {
      this.closeMarkerQuickEdit({ discard: true });
    }


    // 拖动期间的时间换算：以指针当前所在行为准（跨行拖动按新行换算），
    // 行间隙取最近行。基础模式只有一行，行为与旧行几何一致。
    /** @this {import('./waveform-types.js').WaveformInstance} */
    findMarkerRowAtClientY(clientY, fallbackRow = null) {
      const rows = (this.renderedRows?.length
        ? this.renderedRows
        : [...(/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row')))])
        .map((row) => {
          const rect = row.getBoundingClientRect();
          return {
            row,
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left + row.clientLeft,
            width: Math.max(1, row.clientWidth),
            startMs: Number(row.dataset.startMs),
            endMs: Number(row.dataset.endMs),
          };
        });
      const hit = pickMarkerRow(rows, clientY);
      if (hit) return hit;
      return fallbackRow ? {
        row: fallbackRow,
        ...this.captureRowGeometry(fallbackRow),
      } : null;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    markerPointerGeometry(event) {
      const drag = this.markerDrag || this.markerCreateDrag || null;
      const hit = this.findMarkerRowAtClientY(event.clientY, drag?.row || null);
      if (!hit) return null;
      return hit;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    markerPointerTimeMs(event) {
      const geometry = this.markerPointerGeometry(event);
      if (!geometry) return NaN;
      return clamp(
        markerRowTimeMs(geometry, event.clientX),
        0,
        Math.max(0, this.durationMs),
      );
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    _beginMarkerPointerTracking(drag) {
      try { drag.captureTarget?.setPointerCapture?.(drag.pointerId); } catch (_) {}
      this._markerDragMove = (moveEvent) => this.moveMarkerDrag(moveEvent);
      this._markerDragEnd = (upEvent) => this.endMarkerDrag(upEvent);
      window.addEventListener('pointermove', this._markerDragMove);
      window.addEventListener('pointerup', this._markerDragEnd, { once: true });
      window.addEventListener('pointercancel', this._markerDragEnd, { once: true });
      this._markerDragCancel = () => this.cancelCueDrag();
      window.addEventListener('blur', this._markerDragCancel);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    _teardownMarkerPointerTracking(drag) {
      window.removeEventListener('pointermove', this._markerDragMove);
      window.removeEventListener('pointerup', this._markerDragEnd);
      window.removeEventListener('pointercancel', this._markerDragEnd);
      window.removeEventListener('blur', this._markerDragCancel);
      cancelAnimationFrame(drag.frame);
      try { drag.captureTarget?.releasePointerCapture?.(drag.pointerId); } catch (_) {}
      this.stopMarkerEdgeAutoScroll();
    }

    /** @this {import('./waveform-types.js').WaveformInstance} */
    beginMarkerDrag(event, markerId, row, mode) {
      if (!markerEditingEnabled()) return;
      const marker = this.getMarkers().find((candidate) => candidate?.id === markerId);
      if (!marker) return;
      event.preventDefault();
      event.stopPropagation();
      this.focusWaveform?.();
      const geometry = this.captureRowGeometry(row);
      this.markerDrag = {
        pointerId: event.pointerId,
        markerId,
        mode,
        row,
        geometry,
        captureTarget: event.currentTarget,
        startClientX: event.clientX,
        startClientY: event.clientY,
        original: { ...marker },
        pointerStartMs: this.timeFromPointerUnbounded(event, row, geometry),
        pending: { ...marker },
        moved: false,
        frame: 0,
        lastEvent: null,
      };
      this.cancelHoverSeekPreview();
      this.refreshMarkerDragPointerLine();
      this._beginMarkerPointerTracking(this.markerDrag);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    beginMarkerCreateDrag(event, row) {
      if (!markerEditingEnabled()) return;
      event.preventDefault();
      event.stopPropagation();
      this.focusWaveform?.();
      const startMs = this.markerPointerTimeMs(event);
      this.markerCreateDrag = {
        pointerId: event.pointerId,
        mode: 'create',
        row,
        captureTarget: event.currentTarget,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startMs,
        endMs: startMs,
        moved: false,
        frame: 0,
        lastEvent: null,
      };
      this.cancelHoverSeekPreview();
      this.refreshMarkerDragPointerLine();
      this._beginMarkerPointerTracking(this.markerCreateDrag);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    moveMarkerDrag(event) {
      const drag = this.markerDrag || this.markerCreateDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dx = event.clientX - drag.startClientX;
        const dy = event.clientY - drag.startClientY;
        if (dx * dx + dy * dy < MARKER_DRAG_THRESHOLD_PX ** 2) return;
        drag.moved = true;
        drag.captureTarget?.classList?.add('dragging');
      }
      event.preventDefault();
      drag.lastEvent = event;
      if (drag.mode === 'create') this.markerEdgeAutoScroll(event);
      this.applyMarkerDragTime(drag, event);
      if (!drag.frame) {
        drag.frame = requestAnimationFrame(() => {
          drag.frame = 0;
          if ((this.markerDrag === drag) || (this.markerCreateDrag === drag)) {
            this.updateMarkerDragPreview(drag);
          }
        });
      }
    }


    // moveMarkerDrag 的时间换算主体（move / resize / create 三种模式共用）。
    // 视口边缘自动滚动循环也复用：滚动改变指针下的行，需按最后一次指针事件重算。
    /** @this {import('./waveform-types.js').WaveformInstance} */
    applyMarkerDragTime(drag, event) {
      if (drag.mode === 'create') {
        drag.endMs = this.markerPointerTimeMs(event);
        return;
      }
      const pointerMs = this.timeFromPointerUnbounded(event, drag.row, drag.geometry);
      const duration = Math.max(0, this.durationMs);
      if (drag.mode === 'move') {
        const deltaMs = roundMs(pointerMs - drag.pointerStartMs);
        const length = AsrEditorUtils.markerKind(drag.original) === 'region'
          ? drag.original.end - drag.original.start : 0;
        const maxStart = length ? duration - length : Math.round(duration) - 1;
        const start = clamp(drag.original.start + deltaMs, 0, Math.max(0, maxStart));
        drag.pending = length
          ? { ...drag.original, start, end: start + length }
          : { ...drag.original, start };
      } else {
        const edge = drag.mode === 'resize-start' ? 'start' : 'end';
        const anchor = edge === 'start' ? drag.original.end : drag.original.start;
        const min = edge === 'start' ? 0 : anchor + 1;
        const max = edge === 'start' ? anchor - 1 : duration;
        const value = clamp(roundMs(pointerMs), min, Math.max(min, max));
        drag.pending = { ...drag.original, [edge]: value };
      }
    }


    // 视口边缘自动滚动：指针贴近滚动容器上下边缘时持续滚动；
    // 滚动会改变指针下的行，因此每帧用最后一次指针事件重算预览。
    /** @this {import('./waveform-types.js').WaveformInstance} */
    markerEdgeAutoScroll(event) {
      const rect = this.scroll.getBoundingClientRect();
      const direction = event.clientY < rect.top + MARKER_EDGE_SCROLL_PX
        ? -1
        : event.clientY > rect.bottom - MARKER_EDGE_SCROLL_PX ? 1 : 0;
      if (direction === 0) {
        this.stopMarkerEdgeAutoScroll();
        return;
      }
      if (this.markerEdgeScrollDirection === direction && this.markerEdgeScrollFrame) return;
      this.stopMarkerEdgeAutoScroll();
      this.markerEdgeScrollDirection = direction;
      const step = () => {
        if (!(this.markerDrag || this.markerCreateDrag)) {
          this.stopMarkerEdgeAutoScroll();
          return;
        }
        this.scroll.scrollTop += this.markerEdgeScrollDirection * MARKER_EDGE_SCROLL_STEP_PX;
        const drag = this.markerDrag || this.markerCreateDrag;
        const lastEvent = drag?.lastEvent;
        if (drag && lastEvent) {
          // 复用 move 的时间换算并立即重绘预览（本回调已在 rAF 帧内）。
          this.applyMarkerDragTime(drag, lastEvent);
          this.updateMarkerDragPreview(drag);
        }
        this.markerEdgeScrollFrame = requestAnimationFrame(step);
      };
      this.markerEdgeScrollFrame = requestAnimationFrame(step);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    stopMarkerEdgeAutoScroll() {
      if (this.markerEdgeScrollFrame) {
        cancelAnimationFrame(this.markerEdgeScrollFrame);
        this.markerEdgeScrollFrame = 0;
      }
      this.markerEdgeScrollDirection = 0;
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    clearMarkerDragPreviews() {
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-marker-item.drag-preview'))).forEach((element) => element.remove());
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    updateMarkerDragPreview(drag) {
      this.refreshMarkerDragPointerLine();
      this.clearMarkerDragPreviews();
      let range = null;
      if (drag.mode === 'create') {
        const start = Math.min(drag.startMs, drag.endMs);
        const end = Math.max(drag.startMs, drag.endMs);
        if (drag.moved && roundMs(end) - roundMs(start) >= MARKER_REGION_MIN_SPAN_MS) range = { start, end, region: true };
      } else {
        const pending = drag.pending;
        if (AsrEditorUtils.markerKind(pending) === 'region') {
          range = { start: pending.start, end: pending.end, region: true };
        } else {
          range = { start: pending.start, end: pending.start + 1, region: false };
        }
      }
      if (!range) return;
      if (drag.mode !== 'create') {
        // 拖既有标记时隐藏原元素，避免同一标记出现两份。
        (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll(
          `.waveform-marker-item[data-marker-id="${CSS.escape(String(drag.markerId))}"]`,
        ))).forEach((element) => { element.hidden = true; });
      }
      (/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row'))).forEach((row) => {
        const rowStart = Number(row.dataset.startMs);
        const rowEnd = Number(row.dataset.endMs);
        const visibleStart = Math.max(range.start, rowStart);
        const visibleEnd = Math.min(range.end, rowEnd);
        if (visibleEnd <= visibleStart) return;
        const duration = Math.max(1, rowEnd - rowStart);
        const preview = document.createElement('div');
        preview.className = `waveform-marker-item drag-preview ${range.region ? 'region' : 'point'}`;
        preview.style.setProperty('--marker-color', drag.original?.color || drag.pending?.color || '#3e63dd');
        preview.style.left = `${((visibleStart - rowStart) / duration) * 100}%`;
        preview.style.width = range.region ? `${Math.max(
          AsrEditorUtils.MARKER_MIN_VISIBLE_PERCENT,
          ((visibleEnd - visibleStart) / duration) * 100,
        )}%` : '8px';
        if (!range.region) {
          const shape = document.createElement('span');
          shape.className = 'waveform-marker-point-shape';
          shape.setAttribute('aria-hidden', 'true');
          preview.appendChild(shape);
        }
        if (range.region) {
          const label = document.createElement('span');
          label.className = 'waveform-marker-label';
          label.textContent = drag.mode === 'create' ? MAWE_I18N.t('ui.new.region') : (drag.original?.name || '');
          if (drag.mode !== 'create') label.dataset.markerProjectContent = 'true';
          preview.appendChild(label);
        }
        row.appendChild(preview);
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    endMarkerDrag(event) {
      const drag = this.markerDrag || this.markerCreateDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (drag.moved && event.type !== 'pointercancel') this.applyMarkerDragTime(drag, event);
      this._teardownMarkerPointerTracking(drag);
      drag.captureTarget?.classList?.remove('dragging');
      this.clearMarkerDragPreviews();
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-marker-item[hidden]'))).forEach((element) => {
        element.hidden = false;
      });
      if (this.markerDrag === drag) this.markerDrag = null;
      if (this.markerCreateDrag === drag) this.markerCreateDrag = null;
      this.restorePointerLineAfterBoundaryDrag({ clientX: event.clientX, clientY: event.clientY });
      if (event.type === 'pointercancel') return;
      if (drag.mode === 'create') {
        if (!drag.moved) return;
        const start = roundMs(Math.min(drag.startMs, drag.endMs));
        const end = roundMs(Math.max(drag.startMs, drag.endMs));
        if (end - start >= MARKER_REGION_MIN_SPAN_MS) {
          this.options.onMarkerCreateRegion?.(start, end);
        }
        return;
      }
      if (!drag.moved) {
        // 点击（未拖动）：定位试听。单点跳到标记处，区段跳到起点。
        this.options.seek(drag.original.start / 1000, { mouseClick: true });
        this.updatePlayback();
        return;
      }
      if (drag.mode === 'move') {
        const deltaMs = roundMs(drag.pending.start - drag.original.start);
        if (deltaMs) this.options.onMarkerMove?.(drag.markerId, deltaMs);
        return;
      }
      const edge = drag.mode === 'resize-start' ? 'start' : 'end';
      const value = roundMs(drag.pending[edge]);
      if (value !== drag.original[edge]) {
        this.options.onMarkerResize?.(drag.markerId, edge, value);
      }
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    refreshMarkerDragPointerLine() {
      const drag = this.markerDrag || this.markerCreateDrag;
      if (!drag) return;
      this.pointerLineOverrideActive = true;
      const timeMs = drag.mode === 'create' ? roundMs(drag.endMs)
        : drag.mode === 'resize-end' ? drag.pending.end : drag.pending.start;
      // 起点落在换行时间时与下一行的标记片段对齐，终点沿用上一行行尾。
      this.showDragPointerLineAtTime(timeMs,
        drag.mode === 'create' ? drag.endMs < drag.startMs : drag.mode !== 'resize-end');
    }
  }
  const descriptors = Object.getOwnPropertyDescriptors(WaveformMethods.prototype);
  delete descriptors.constructor;
  return Object.assign(descriptors, {
    pickMarkerRow: { value: pickMarkerRow },
    markerRowTimeMs: { value: markerRowTimeMs },
  });
}
