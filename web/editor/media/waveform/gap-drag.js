import { MAWE_I18N } from '../../../shared/editor-i18n.js';
// gap-drag: waveform class methods with explicit dependencies.
import { AsrEditorUtils } from '../../../shared/editor-utils.js';
import { AsrGapRemoveCore } from '../../../shared/gap-remove-core.js';
export function createWaveformModule(dependencies) {
  'use strict';
  const { POINTER_DRAG_THRESHOLD_PX, ROUND_MS, clamp, gapOperationAllowsBoundary, roundMs } = dependencies;

  class WaveformMethods {


    /** @this {import('./waveform-types.js').WaveformInstance} */
    beginGapBoundaryDrag(event, index, row, edge) {
      if (event.button !== 0 || !gapOperationAllowsBoundary(this.options.getGapOperationMode?.())) return;
      event.preventDefault();
      event.stopPropagation();
      const gaps = this.options.getGapRemoveGaps?.() || [];
      this.gapBoundaryDrag = {
        pointerId: event.pointerId,
        index,
        edge,
        row,
        startClientX: event.clientX,
        startClientY: event.clientY,
        originalGaps: gaps.map((gap) => ({ ...gap })),
        nextGaps: gaps.map((gap) => ({ ...gap })),
        captureTarget: event.currentTarget,
        changed: false,
        moved: false,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      window.addEventListener('pointermove', this._gapBoundaryMove = (moveEvent) => this.moveGapBoundaryDrag(moveEvent));
      window.addEventListener('pointerup', this._gapBoundaryEnd = (upEvent) => this.endGapBoundaryDrag(upEvent), { once: true });
      window.addEventListener('pointercancel', this._gapBoundaryEnd, { once: true });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    beginGapMoveDrag(event, index, row, mode) {
      if (event.button !== 0 || !['move', 'copy'].includes(mode)) return;
      const gaps = this.options.getGapRemoveGaps?.() || [];
      const original = gaps[index];
      if (!original) return;
      const captureTarget = event.currentTarget;
      this.gapMoveDrag = {
        pointerId: event.pointerId,
        index,
        mode,
        row,
        captureTarget,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPointerMs: this.timeFromPointerUnbounded(event, row),
        originalGaps: gaps,
        nextGaps: gaps,
        linkedMove: mode === 'move' ? AsrGapRemoveCore.linkedRestoredGapMove(gaps, index, 0) : null,
        targetGap: { ...original },
        deltaMs: 0,
        changed: false,
        moved: false,
      };
      captureTarget.setPointerCapture?.(event.pointerId);
      window.addEventListener('pointermove', this._gapMoveMove = (moveEvent) => this.moveGapMoveDrag(moveEvent));
      window.addEventListener('pointerup', this._gapMoveEnd = (upEvent) => this.endGapMoveDrag(upEvent), { once: true });
      window.addEventListener('pointercancel', this._gapMoveEnd, { once: true });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    gapMoveTarget(original, deltaMs) {
      const length = Math.max(1, Number(original?.end) - Number(original?.start));
      const duration = Number(this.durationMs);
      const maxStart = Number.isFinite(duration) && duration > 0
        ? Math.max(0, duration - length) : Infinity;
      const start = Math.min(maxStart, Math.max(0, Number(original?.start) + deltaMs));
      return { ...original, start, end: start + length };
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    moveGapMoveDrag(event) {
      const drag = this.gapMoveDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dx = event.clientX - drag.startClientX;
        const dy = event.clientY - drag.startClientY;
        if (dx * dx + dy * dy < POINTER_DRAG_THRESHOLD_PX ** 2) return;
        drag.moved = true;
        drag.captureTarget.classList.add('dragging');
      }
      event.preventDefault();
      const pointerMs = this.timeFromPointerUnbounded(event, drag.row);
      const deltaMs = roundMs(pointerMs - drag.startPointerMs);
      if (drag.linkedMove) {
        const move = AsrGapRemoveCore.linkedRestoredGapMove(drag.originalGaps, drag.index, deltaMs);
        if (!move) return;
        drag.linkedMove = move;
        drag.deltaMs = move.offset;
        drag.changed = move.offset !== 0;
        this.scheduleGapMovePreview(drag);
        return;
      }
      const target = this.gapMoveTarget(drag.originalGaps[drag.index], deltaMs);
      drag.deltaMs = target.start - drag.originalGaps[drag.index].start;
      drag.targetGap = drag.mode === 'move' && drag.deltaMs
        ? AsrGapRemoveCore.mergeRemovedGapMoveTarget(drag.originalGaps, drag.index, target)
        : target;
      drag.nextGaps = drag.mode === 'copy'
        ? AsrEditorUtils.copyGapRemoveRange(
          drag.originalGaps, drag.index, drag.deltaMs, this.durationMs,
        )
        : AsrEditorUtils.moveGapRemoveRange(
          drag.originalGaps, drag.index, drag.deltaMs, this.durationMs,
        );
      drag.changed = JSON.stringify(drag.nextGaps) !== JSON.stringify(drag.originalGaps);
      this.scheduleGapMovePreview(drag);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    scheduleGapMovePreview(drag) {
      if (this.gapMovePreviewFrame) return;
      this.gapMovePreviewFrame = requestAnimationFrame(() => {
        this.gapMovePreviewFrame = 0;
        if (this.gapMoveDrag === drag) this.previewGapMoveDrag(drag);
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    clearGapMovePreview() {
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-drag-preview'))).forEach((element) => element.remove());
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    previewGapMoveDrag(drag) {
      this.clearGapMovePreview();
      const currentGaps = this.options.getGapRemoveGaps?.() || [];
      this.refreshGapBlocks(currentGaps);
      if (!drag.moved || currentGaps !== drag.originalGaps) return;
      const { firstIndex = drag.index, lastIndex = drag.index } = drag.linkedMove || {};
      if (drag.mode === 'move') {
        (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-block[data-gap-index]')))
          .forEach((block) => {
            const index = Number(block.dataset.gapIndex);
            const gap = currentGaps[index];
            const merged = !drag.linkedMove && drag.deltaMs && drag.targetGap.removed && gap?.removed
              && gap.start < drag.targetGap.end && gap.end > drag.targetGap.start;
            if (merged || (index >= firstIndex && index <= lastIndex)) block.hidden = true;
          });
      }
      const targets = drag.linkedMove?.preview || [drag.targetGap];
      (/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row'))).forEach((row) => {
        const rowStart = Number(row.dataset.startMs);
        const rowEnd = Number(row.dataset.endMs);
        for (const target of targets) {
          if (target.end <= rowStart || target.start >= rowEnd) continue;
          const preview = document.createElement('div');
          preview.className = `waveform-gap-block waveform-gap-drag-preview ${drag.mode}`;
          if (target.removed === false) preview.classList.add('restored');
          const label = document.createElement('span');
          label.className = 'waveform-gap-label';
          label.textContent = drag.mode === 'copy' ? MAWE_I18N.t('ui.drag.copy') : MAWE_I18N.t('ui.drag.move');
          preview.appendChild(label);
          this.layoutGapBlock(preview, target, rowStart, rowEnd);
          row.appendChild(preview);
        }
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    endGapMoveDrag(event) {
      const drag = this.gapMoveDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      window.removeEventListener('pointermove', this._gapMoveMove);
      window.removeEventListener('pointerup', this._gapMoveEnd);
      window.removeEventListener('pointercancel', this._gapMoveEnd);
      try { drag.captureTarget.releasePointerCapture?.(event.pointerId); } catch (_) {}
      drag.captureTarget.classList.remove('dragging');
      this.clearGapMovePreview();
      this.gapMoveDrag = null;
      const currentGaps = this.options.getGapRemoveGaps?.() || [];
      this.refreshGapBlocks(currentGaps);
      if (event.type === 'pointercancel' || !drag.moved) return;
      this.suppressGapClickUntil = Date.now() + 250;
      if (!drag.changed || currentGaps !== drag.originalGaps) return;
      if (drag.mode === 'copy') this.options.copyGap?.(drag.index, drag.deltaMs);
      else this.options.moveGap?.(drag.index, drag.deltaMs, drag.linkedMove ? drag.originalGaps : null);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    refreshGapBlocks(gaps) {
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-block'))).forEach((block) => {
        const gap = gaps[Number(block.dataset.gapIndex)];
        const row = (/** @type {import('./waveform-types.js').WaveformRow} */ (block.closest('.waveform-row')));
        if (!gap || !row) {
          block.hidden = true;
          return;
        }
        this.layoutGapBlock(block, gap, Number(row.dataset.startMs), Number(row.dataset.endMs));
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    clearGapBoundaryPreview() {
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-boundary-preview'))).forEach((element) => element.remove());
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    appendGapBoundaryPreview(row, gap, index) {
      const preview = document.createElement('div');
      preview.className = 'waveform-gap-block waveform-gap-boundary-preview';
      preview.dataset.gapIndex = String(index);
      preview.classList.toggle('restored', gap.removed === false);
      preview.title = MAWE_I18N.t('ui.preview.of.the.gap.boundary.being.dragged');
      const label = document.createElement('span');
      label.className = 'waveform-gap-label';
      label.textContent = MAWE_I18N.t('ui.boundary.preview');
      preview.appendChild(label);
      const rowStart = Number(row.dataset.startMs);
      const rowEnd = Number(row.dataset.endMs);
      this.layoutGapBlock(preview, gap, rowStart, rowEnd);
      row.appendChild(preview);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    previewGapBoundaryDrag(drag) {
      this.clearGapBoundaryPreview();
      this.refreshGapBlocks(drag.originalGaps);
      if (!drag.moved) return;
      const original = drag.originalGaps[drag.index];
      if (!original) return;
      const anchor = drag.edge === 'start' ? original.end - 1 : original.start + 1;
      const target = drag.nextGaps.find((gap) => (
        gap.removed === original.removed && gap.start <= anchor && gap.end > anchor
      ));
      if (!target) return;
      const renderTarget = (nextGap, originalIndex) => {
        (/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row'))).forEach((row) => {
          const rowStart = Number(row.dataset.startMs);
          const rowEnd = Number(row.dataset.endMs);
          const existing = [...(/** @type {NodeListOf<HTMLElement>} */ (row.querySelectorAll(
            `.waveform-gap-block[data-gap-index="${originalIndex}"]`,
          )))].find((block) => !block.classList.contains('waveform-gap-boundary-preview'));
          if (existing) {
            this.layoutGapBlock(existing, nextGap, rowStart, rowEnd);
          } else if (nextGap.end > rowStart && nextGap.start < rowEnd) {
            this.appendGapBoundaryPreview(row, nextGap, originalIndex);
          }
        });
      };
      renderTarget(target, drag.index);
      const adjacentIndex = drag.edge === 'start' ? drag.index - 1 : drag.index + 1;
      const adjacentOriginal = drag.originalGaps[adjacentIndex];
      const shared = adjacentOriginal && (
        drag.edge === 'start'
          ? adjacentOriginal.end === original.start
          : adjacentOriginal.start === original.end
      );
      if (!shared) return;
      const adjacentAnchor = drag.edge === 'start' ? adjacentOriginal.start + 1 : adjacentOriginal.end - 1;
      const adjacentTarget = drag.nextGaps.find((gap) => (
        gap.removed === adjacentOriginal.removed
        && gap.start <= adjacentAnchor && gap.end > adjacentAnchor
      ));
      if (!adjacentTarget) return;
      renderTarget(adjacentTarget, adjacentIndex);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    moveGapBoundaryDrag(event) {
      const drag = this.gapBoundaryDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dx = event.clientX - drag.startClientX;
        const dy = event.clientY - drag.startClientY;
        if (dx * dx + dy * dy < POINTER_DRAG_THRESHOLD_PX ** 2) return;
        drag.moved = true;
        drag.captureTarget.classList.add('dragging');
      }
      event.preventDefault();
      const valueMs = clamp(
        roundMs(this.timeFromPointerUnbounded(event, drag.row)),
        0,
        Math.max(0, this.durationMs),
      );
      drag.nextGaps = AsrEditorUtils.resizeGapRemoveBoundary(
        drag.originalGaps,
        drag.index,
        drag.edge,
        valueMs,
      );
      drag.changed = JSON.stringify(drag.nextGaps) !== JSON.stringify(drag.originalGaps);
      drag.valueMs = valueMs;
      this.scheduleGapPreview(drag);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    scheduleGapPreview(drag) {
      // 与字幕块拖拽同理：合并到每帧最多一次预览重排
      if (this.gapPreviewFrame) return;
      this.gapPreviewFrame = requestAnimationFrame(() => {
        this.gapPreviewFrame = 0;
        if (this.gapBoundaryDrag === drag) this.previewGapBoundaryDrag(drag);
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    endGapBoundaryDrag(event) {
      const drag = this.gapBoundaryDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      window.removeEventListener('pointermove', this._gapBoundaryMove);
      window.removeEventListener('pointerup', this._gapBoundaryEnd);
      window.removeEventListener('pointercancel', this._gapBoundaryEnd);
      try { drag.captureTarget.releasePointerCapture?.(event.pointerId); } catch (_) {}
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-block.dragging'))).forEach((block) => block.classList.remove('dragging'));
      this.clearGapBoundaryPreview();
      this.gapBoundaryDrag = null;
      if (event.type === 'pointercancel' || !drag.changed) {
        this.refreshGapBlocks(drag.originalGaps);
        return;
      }
      this.suppressGapClickUntil = Date.now() + 250;
      this.options.resizeGapBoundary?.(drag.index, drag.edge, drag.valueMs);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    beginGapRangeDrag(event, row, { removed = !event.altKey, captureTarget = row, clipToRemoved = false } = {}) {
      event.preventDefault();
      event.stopPropagation();
      const startMs = this.gapRangePointerTime(event, row);
      this.clearGapRangePreviews();
      this.gapRangeDrag = {
        pointerId: event.pointerId,
        row,
        captureTarget,
        clipToRemoved,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startMs,
        endMs: startMs,
        removed,
        moved: false,
        previews: [],
      };
      captureTarget.setPointerCapture?.(event.pointerId);
      window.addEventListener('pointermove', this._gapRangeMove = (moveEvent) => this.moveGapRangeDrag(moveEvent));
      window.addEventListener('pointerup', this._gapRangeEnd = (upEvent) => this.endGapRangeDrag(upEvent), { once: true });
      window.addEventListener('pointercancel', this._gapRangeEnd, { once: true });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    gapRangePointerTime(event, row) {
      return clamp(
        this.timeFromPointerUnbounded(event, row),
        0,
        Math.max(0, this.durationMs),
      );
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    clearGapRangePreviews() {
      (/** @type {NodeListOf<HTMLElement>} */ (this.content.querySelectorAll('.waveform-gap-range-preview'))).forEach((element) => element.remove());
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    layoutGapRangePreview(drag) {
      if (!drag.moved) {
        drag.previews = [];
        this.clearGapRangePreviews();
        return;
      }
      const previews = [];
      this.clearGapRangePreviews();
      drag.previews = previews;
      const removedRanges = drag.clipToRemoved ? (this.options.getRemovedGapRanges?.() || []) : null;
      let start = Math.min(drag.startMs, drag.endMs);
      let end = Math.max(drag.startMs, drag.endMs);
      if (removedRanges) {
        // 提交也会按同一粒度取整，避免预览与松手后的边界错位。
        start = roundMs(start);
        end = roundMs(end);
        if (end - start < ROUND_MS) return;
      }
      (/** @type {NodeListOf<import('./waveform-types.js').WaveformRow>} */ (this.content.querySelectorAll('.waveform-row'))).forEach((row) => {
        const rowStart = Number(row.dataset.startMs);
        const rowEnd = Number(row.dataset.endMs);
        if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd) || rowEnd <= rowStart) return;

        let visibleStart;
        let visibleEnd;
        if (end <= start) {
          // 保留按下瞬间的细小指示条；真正的范围仍按半开区间拆分到各行。
          if (row !== drag.row) return;
          let point = clamp(start, rowStart, rowEnd);
          if (point >= rowEnd) point = Math.max(rowStart, rowEnd - 1);
          visibleStart = point;
          visibleEnd = Math.min(rowEnd, point + 1);
        } else {
          if (end <= rowStart || start >= rowEnd) return;
          visibleStart = Math.max(start, rowStart);
          visibleEnd = Math.min(end, rowEnd);
        }
        if (visibleEnd <= visibleStart) return;
        const ranges = removedRanges
          ? AsrGapRemoveCore.clipRemovedGapRanges(removedRanges, visibleStart, visibleEnd)
          : [{ start: visibleStart, end: visibleEnd }];
        const duration = Math.max(1, rowEnd - rowStart);
        for (const range of ranges) {
          const preview = document.createElement('div');
          preview.className = `waveform-gap-range-preview ${drag.removed ? 'remove' : 'restore'}`;
          preview.classList.toggle('clipped', drag.clipToRemoved);
          if (previews.length === 0) {
            const label = document.createElement('span');
            label.textContent = drag.removed ? MAWE_I18N.t('ui.drag.silence') : MAWE_I18N.t('ui.restore.audio');
            preview.appendChild(label);
          }
          const width = ((range.end - range.start) / duration) * 100;
          preview.style.left = `${((range.start - rowStart) / duration) * 100}%`;
          preview.style.width = `${removedRanges ? width : Math.max(0.25, width)}%`;
          row.appendChild(preview);
          previews.push(preview);
        }
      });
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    moveGapRangeDrag(event) {
      const drag = this.gapRangeDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dx = event.clientX - drag.startClientX;
        const dy = event.clientY - drag.startClientY;
        if (dx * dx + dy * dy < POINTER_DRAG_THRESHOLD_PX ** 2) return;
        drag.moved = true;
      }
      event.preventDefault();
      drag.endMs = this.gapRangePointerTime(event, drag.row);
      this.layoutGapRangePreview(drag);
    }


    /** @this {import('./waveform-types.js').WaveformInstance} */
    endGapRangeDrag(event) {
      const drag = this.gapRangeDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      window.removeEventListener('pointermove', this._gapRangeMove);
      window.removeEventListener('pointerup', this._gapRangeEnd);
      window.removeEventListener('pointercancel', this._gapRangeEnd);
      try { drag.captureTarget?.releasePointerCapture?.(event.pointerId); } catch (_) {}
      this.clearGapRangePreviews();
      this.gapRangeDrag = null;
      if (event.type === 'pointercancel' || !drag.moved) return;
      // 已越过拖动阈值：收尾 click 会落在被捕获（或重绘重建）的空隙块上，
      // 抑制它，避免把真正的恢复拖动误当 Alt 单击切换整段。
      if (drag.clipToRemoved) this.suppressGapClickUntil = Date.now() + 250;
      const start = roundMs(Math.min(drag.startMs, drag.endMs));
      const end = roundMs(Math.max(drag.startMs, drag.endMs));
      if (end - start < ROUND_MS) return;
      this.options.applyGapRange?.(start, end, drag.removed, { clipToRemoved: drag.clipToRemoved });
    }
  }
  const descriptors = Object.getOwnPropertyDescriptors(WaveformMethods.prototype);
  delete descriptors.constructor;
  return descriptors;
}
