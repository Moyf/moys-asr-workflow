import { appendSubtitleRoleActions } from '../cues/selected-subtitle-roles.js';
import { caretInfoFromPoint } from '../cues/editor-inline-edit.js';
import { MaweAi } from '../ai/editor-wiring-ai.js';
import { openAgentTask } from '../io/editor-agent-bridge.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { addExtensionAtWaveformTime, addCueAtWaveformTime } from '../cues/editor-add-cue.js';
import { unbindSelectedSubtitlePair, alignmentIndices, menuAlignmentAction, bindSelectedSubtitlePair, beginPendingExtensionBinding } from '../cues/editor-binding-align.js';
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { commitCuePanelEdit, setCuePanelTarget, focusCuePanelText } from '../cues/editor-cue-panel.js';
import { mergeSubtitlesFromUser } from '../cues/editor-merge-adjacent.js';
import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { splitFromContextMenu } from '../cues/editor-split-context.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { MaweStickerPicker } from '../cues/editor-sticker-picker.js';
import { seekFromWaveform } from '../cues/editor-text-cleanup.js';
import { MaweTextProcess } from '../cues/editor-text-process.js';
import { MaweWordTiming } from '../cues/editor-word-timing.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweSpeakerManager } from '../styles/editor-speaker-manager.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweDom } from './editor-dom.js';
import { MaweGapRemoveData } from './editor-gap-remove-data.js';
import { MaweGapRemoveUi } from './editor-gap-remove-ui.js';
import { MaweHint } from './editor-hint.js';
import { updateSelectionCountText } from '../cues/editor-overlay-cue-selection.js';
export let MaweContextMenus;
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 右键菜单：字幕/副字幕/空隙/波形空白菜单与定位。
// 由 split-cluster codemod 自 editor.js 拆出。
import {
  getOverlayTrack,
  addOverlayAtWaveformTime,
  convertMainCuesToOverlay,
  convertOverlayCueToMain,
  deleteOverlayCues,
  assignOverlayColor,
  clearOverlayColorOnTargets,
  clearOverlaySticker,
  colorGroupHeadIndex,
  detachColorFromGroup,
} from '../cues/overlay-track.js';

function colorShortcutHint(slot) {
  const key = MaweShortcuts.shortcutLabel('color-' + slot);
  return key ? ' · ' + key : '';
}

function colorRangeHintText() {
  const palette = MaweColors.ACTIVE_COLOR_PALETTE;
  return palette.every((_, index) => MaweShortcuts.shortcutLabel('color-' + (index + 1)) === String(index + 1))
    ? `1~${palette.length}` : '';
}

export function initMaweContextMenus() {
  'use strict';

  // 装配器无参调用；宿主对象固定为当前页面 window。
  // 顶层 DOM 查询/监听随函数体在装配器调用位次执行，时机不变（G07 gate）。

  const altClickHint = () => `${AsrEditorUtils.altKeyLabel()}+点击`;



  // 右键菜单不是模态框。执行前确认目标仍是原轨原行，避免把旧下标用到新选区。
  function trackMenuScope(kind, track, indices) {
    const overlay = kind === 'overlay';
    const selected = [...MaweState.selection.indices(kind)];
    const linked = new Set(overlay ? [] : selected.filter(i => MaweState.selection.isPassiveExtension(i)));
    const cues = indices.map(i => track.segments[i]);
    const disabled = cues.map(cue => Boolean(cue.disabled));
    const guard = fn => () => {
      const currentTrack = overlay ? getOverlayTrack() : MaweMultiSubtitleCore.getActiveExtensionTrack();
      const current = MaweState.selection.indices(kind);
      if (track !== currentTrack || !(overlay ? track.enabled : MaweMultiSubtitleCore.multiSubtitleVisible())
          || current.size !== selected.length || selected.some(i => !current.has(i)
            || (!overlay && linked.has(i) !== MaweState.selection.isPassiveExtension(i)))
          || indices.some((i, k) => track.segments[i] !== cues[k] || MaweSelection.isHiddenDisabled(i, track)
            || Boolean(cues[k].disabled) !== disabled[k])) {
        MaweHint.flashHint(MAWE_I18N.t('ui.menu.reopen.changed'), 'warning');
        return;
      }
      fn();
    };
    // 同主轨：全禁用才显示“启用”。混合选区只写入实际发生变化的行。
    const enable = disabled.every(Boolean);
    const changed = indices.filter((_, k) => disabled[k] === enable);
    const batch = indices.length > 1;
    const statusLabel = overlay
      ? (batch ? (enable ? '启用选中的叠加字幕' : '禁用选中的叠加字幕') : (enable ? '启用此条' : '禁用此条'))
      : (batch ? (enable ? '启用选中的副字幕' : '禁用选中的副字幕') : (enable ? '启用副字幕' : '禁用副字幕'));
    const toggle = guard(() => MaweStickerPicker.toggleDisabled(changed, overlay ? 'overlay' : track));
    return { batch, guard, statusLabel, toggle };
  }

  let updateWaveformGapItem;
  window.addEventListener('keydown', event => updateWaveformGapItem?.(event));
  window.addEventListener('keyup', event => updateWaveformGapItem?.(event));
  window.addEventListener('blur', () => updateWaveformGapItem?.());


  function findWaveformCueAtTime(timeMs, segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) {
    const time = Number(timeMs);
    if (!Number.isFinite(time)) return -1;
    const list = Array.isArray(segments) ? segments : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    return list.findIndex((segment) => {
      const start = Number(segment?.start);
      const end = Number(segment?.end);
      return Number.isFinite(start) && Number.isFinite(end) && start < time && time < end;
    });
  }



  // 右键波形背景：添加空隙、创建字幕，或按右键对应的音频位置拆分命中的字幕。
  function showWaveformBlankMenu(timeMs, clickX, clickY, track = 'main', openEvent) {
  MaweDom.ctxmenu.innerHTML = '';
  // 空白波形按鼠标实际落入的 lane 决定创建轨道；但拆分动作按时间点上
  // 实际存在的两条轨道分别展示，避免用户为了拆副字幕必须先点到副轨空白。
  const effectiveTrack = track === 'extension' && MaweMultiSubtitleCore.multiSubtitleVisible() ? 'extension' : 'main';
  function addItem(label, kbd, fn, disabled = false) {
    const it = document.createElement('div');
    it.className = `item${disabled ? ' disabled' : ''}`;
    const lbl = document.createElement('span'); lbl.textContent = label;
    it.appendChild(lbl);
    const kb = document.createElement('kbd');
    kb.textContent = kbd || '';
    if (!kbd) kb.style.visibility = 'hidden';
    it.appendChild(kb);
    if (!disabled) {
      it.addEventListener('click', event => { MaweDom.ctxmenu.classList.remove('show'); fn(event); });
    }
    MaweDom.ctxmenu.appendChild(it);
    return lbl;
  }
  function addSep() {
    const sep = document.createElement('div');
    sep.className = 'sep';
    MaweDom.ctxmenu.appendChild(sep);
  }
  const mainIdx = findWaveformCueAtTime(timeMs, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
  const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const extensionIdx = findWaveformCueAtTime(timeMs, extensionTrack?.segments);
  if (effectiveTrack === 'extension') {
    addItem(
      '创建副字幕',
      'N',
      () => addExtensionAtWaveformTime(timeMs, clickX, clickY, extensionTrack),
      extensionIdx >= 0,
    );
  } else {
    addItem(
      '创建字幕',
      'N',
      () => addCueAtWaveformTime(timeMs, clickX, clickY),
      mainIdx >= 0,
    );
    // 叠加轨启用时提供「创建叠加字幕」：主字幕占用的时间点也能创建
    // （落叠加轨），与主字幕共存；同时间点已有叠加字幕时置灰。
    if (getOverlayTrack()?.enabled === true) {
      addItem(
        '创建叠加字幕',
        '',
        () => addOverlayAtWaveformTime(timeMs, clickX, clickY),
        findWaveformCueAtTime(timeMs, getOverlayTrack()?.segments) >= 0,
      );
    }
  }
  if (Array.isArray(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) && AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length) {
    addItem(
      '按音频位置拆分主字幕',
      MaweShortcuts.splitVariantLabel('b'),
      () => splitFromContextMenu(mainIdx, clickX, clickY, timeMs),
      mainIdx < 0,
    );
  }
  // 拆分副字幕是多重字幕编辑动作；关闭多重字幕（副轨数据保留但不再参与编辑）时不提供。
  if (MaweMultiSubtitleCore.multiSubtitleVisible() && Array.isArray(extensionTrack?.segments) && extensionTrack.segments.length) {
    addItem(
      '按音频位置拆分副字幕',
      '',
      () => MaweSplitCore.openExtensionSplitModal(extensionIdx, timeMs, extensionTrack),
      extensionIdx < 0,
    );
  }
  addSep();
  const isMac = AsrEditorUtils.isMacPlatform();
  const fillEntireGap = event => Boolean(event?.shiftKey || (isMac && event?.altKey));
  const gapLabel = addItem('添加空隙', isMac ? 'Shift / ⌥' : 'Shift', event => {
    if (fillEntireGap(event)) MaweGapRemoveUi.fillEntireMediaGap();
    else MaweGapRemoveUi.addGapAtWaveformTime(timeMs);
  });
  if (MaweGapRemoveData.getGapRemoveGaps().some((gap) => gap.removed !== false)) {
    addItem('填充区间空隙', '', () => MaweGapRemoveUi.fillGapRangeAtWaveformTime(timeMs));
  }

  MaweDom.ctxmenu.classList.add('show');
  let showingFill;
  updateWaveformGapItem = event => {
    if (!gapLabel.isConnected || !MaweDom.ctxmenu.classList.contains('show')) return;
    const fill = fillEntireGap(event);
    if (showingFill === fill) return;
    showingFill = fill;
    gapLabel.textContent = fill ? MAWE_I18N.t('ui.fill.entire.media.with.a.gap') : MAWE_I18N.t('ui.add.gap');
    const rect = MaweDom.ctxmenu.getBoundingClientRect();
    const nx = clickX + rect.width > window.innerWidth ? window.innerWidth - rect.width - 4 : clickX;
    const ny = clickY + rect.height > window.innerHeight ? window.innerHeight - rect.height - 4 : clickY;
    MaweDom.ctxmenu.style.left = nx + 'px';
    MaweDom.ctxmenu.style.top = ny + 'px';
  };
  updateWaveformGapItem(openEvent);
}



  // === 右键菜单 ===
  let ctxLastClickX = 0, ctxLastClickY = 0;

  function createContextSubmenu(label, className = '') {
    const wrapper = document.createElement('div');
    wrapper.className = `ctxmenu-submenu ${className}`.trim();
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'item ctxmenu-submenu-toggle';
    head.setAttribute('aria-haspopup', 'true');
    head.setAttribute('aria-expanded', 'false');
    const text = document.createElement('span');
    text.textContent = label;
    const arrow = document.createElement('span');
    arrow.className = 'ctxmenu-submenu-arrow';
    arrow.textContent = '›';
    arrow.setAttribute('aria-hidden', 'true');
    head.append(text, arrow);
    const list = document.createElement('div');
    list.className = 'ctxmenu-submenu-list';
    list.hidden = true;
    wrapper.append(head, list);
    let closeTimer;
    function setOpen(open) {
      clearTimeout(closeTimer);
      if (open) {
        for (const sibling of wrapper.parentElement.children) {
          if (sibling !== wrapper && sibling.classList.contains('ctxmenu-submenu')) {
            sibling.dispatchEvent(new Event('close-submenu'));
          }
        }
      }
      list.hidden = !open;
      head.setAttribute('aria-expanded', String(open));
      if (!open) {
        list.querySelectorAll('.ctxmenu-submenu').forEach(child => child.dispatchEvent(new Event('close-submenu')));
        return;
      }
      const anchor = head.getBoundingClientRect();
      const rect = list.getBoundingClientRect();
      const left = anchor.right + rect.width <= window.innerWidth - 4
        ? anchor.right : anchor.left - rect.width;
      list.style.left = `${Math.max(4, Math.min(left, window.innerWidth - rect.width - 4))}px`;
      list.style.top = `${Math.max(4, Math.min(anchor.top - 4, window.innerHeight - rect.height - 4))}px`;
      arrow.textContent = left < anchor.left ? '‹' : '›';
    }
    wrapper.addEventListener('close-submenu', () => setOpen(false));
    wrapper.addEventListener('pointerenter', () => setOpen(true));
    wrapper.addEventListener('pointerleave', () => {
      closeTimer = setTimeout(() => setOpen(false), 180);
    });
    head.addEventListener('click', event => {
      event.stopPropagation();
      setOpen(true);
    });
    wrapper.addEventListener('keydown', event => {
      if (event.key === 'ArrowRight' && event.target === head) {
        event.preventDefault(); event.stopPropagation();
        setOpen(true);
        /** @type {HTMLButtonElement} */ (list.querySelector('button, [tabindex="0"]'))?.focus();
      } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        setOpen(false);
        head.focus();
      }
    });
    return { wrapper, list };
  }

  function addSpeakerSubmenu(track, indices, segment, kind) {
    const refs = [...new Set(indices)].filter(index => track?.segments?.[index])
      .map(index => ({ track_id: track.id, segment_id: track.segments[index].id }));
    const { wrapper, list } = createContextSubmenu('分配说话人', 'speaker-context-menu');
    (MaweBoot.DATA.speakers || []).forEach(speaker => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'item';
      item.dataset.speakerProjectContent = '';
      item.dataset.speakerContextIdentity = speaker.id;
      item.style.setProperty('--speaker-color', speaker.color);
      item.setAttribute('aria-pressed', String(indices.every(index => track.segments[index]?.speaker === speaker.id)));
      item.textContent = `${MaweCueElements.speakerName(speaker)}（${speaker.id}）`;
      item.addEventListener('click', () => {
        MaweDom.ctxmenu.classList.remove('show');
        MaweSpeakerLabels.assignIdentity(refs, speaker.id);
      });
      list.appendChild(item);
    });
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'item';
    clear.textContent = MAWE_I18N.t('ui.clear.speaker');
    clear.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      MaweSpeakerLabels.assignIdentity(refs, null);
    });
    clear.disabled = !indices.some(index => track.segments[index]?.speaker);
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.className = 'item';
    manage.textContent = MAWE_I18N.t('ui.manage.speakers');
    manage.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      MaweSpeakerManager.open();
    });
    list.append(clear, manage);
    MaweDom.ctxmenu.appendChild(wrapper);
    if (segment.speaker == null) return;
    const selectAll = document.createElement('button');
    selectAll.type = 'button';
    selectAll.className = 'item';
    selectAll.textContent = MAWE_I18N.t('ui.select.this.speaker.s.subtitles.in.this.track');
    selectAll.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      commitCuePanelEdit();
      MaweSelection.clearSelection({ silent: true });
      track.segments.forEach((cue, index) => {
        if (cue.speaker === segment.speaker) MaweState.selection.add(kind, index);
      });
      const first = MaweState.selection.indices(kind).values().next().value;
      if (first !== undefined) setCuePanelTarget(kind, first, kind === 'extension' ? track.id : null);
      MaweSelection.updateMultiSelectionClasses();
      if (kind === 'main') {
        MaweCoreState.container.querySelectorAll('.cue[data-idx]').forEach(row => {
          row.classList.toggle('selected', MaweState.selection.indices('main').has(Number(row.dataset.idx)));
        });
      }
      if (kind === 'overlay') {
        MaweCoreState.container.querySelectorAll('.cue[data-overlay-idx]').forEach(row => {
          row.classList.toggle('selected', MaweState.selection.indices('overlay').has(Number(row.dataset.overlayIdx)));
        });
      }
      MaweCoreState.waveformEditor?.updateSelection();
      updateSelectionCountText();
    });
    MaweDom.ctxmenu.appendChild(selectAll);
  }

  function refreshSpeakerContextLanguage() {
    MaweDom.ctxmenu.querySelectorAll('[data-speaker-context-identity]').forEach(item => {
      const speaker = (MaweBoot.DATA.speakers || []).find(entry => entry.id === item.dataset.speakerContextIdentity);
      if (speaker) item.textContent = `${MaweCueElements.speakerName(speaker)}（${speaker.id}）`;
    });
    MaweDom.ctxmenu.querySelectorAll('[data-speaker-context-slot]').forEach(swatch => {
      const slot = Number(swatch.dataset.speakerContextSlot);
      const speaker = (MaweBoot.DATA.speakers || []).find(entry => entry.id === MaweBoot.DATA.speaker_shortcuts?.[String(slot)]);
      const name = speaker ? MaweCueElements.speakerName(speaker) : MaweCueElements.speakerUi('空槽', 'Empty slot');
      swatch.title = `${name}${speaker ? `（${speaker.id}）` : ''}${colorShortcutHint(slot)}`;
      swatch.setAttribute('aria-label', swatch.title);
    });
  }

  document.addEventListener('mawe:languagechange', refreshSpeakerContextLanguage);


  function addSplitMergeSubmenu(kind, index, { timeMs = null, textOffset = null, track = null } = {}) {
    const { wrapper, list } = createContextSubmenu('拆分后合并', 'split-merge-submenu');
    const segments = kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : track?.segments;
    for (const [direction, label] of [
      ['previous', '左半句合并至上一条'],
      ['next', '右半句合并至下一条'],
    ]) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'item';
      item.textContent = label;
      const target = MaweSplitCore.splitMergeTarget(kind, segments, index, direction, track);
      if (target.reason) {
        item.setAttribute('aria-disabled', 'true');
        item.classList.add('disabled');
        item.title = target.reason;
      } else {
        item.addEventListener('click', () => {
          MaweDom.ctxmenu.classList.remove('show');
          MaweSplitCore.openSplitThenMerge(kind, index, direction, { timeMs, textOffset, track });
        });
      }
      list.appendChild(item);
    }
    MaweDom.ctxmenu.appendChild(wrapper);
  }

  // 「左右添加字符」子菜单：数据驱动预设 + 自定义输入。插入一律双符号形式；
  // 「单双符号」设置只影响识别/解析，不影响这里插入的内容。
  // ASS 特殊文本格式预设仅在当前工程启用 ASS 字幕模式时展示。
  // 分组：行内 MASS ／ 分隔线 ／ 句级效果（标签缀「整句」胶囊）／ 分隔线 ／ 常驻 +
  // 自定义；组序与组内排序都跟随 WRAP_CHAR_PRESETS 数组序。
  // targets 是主字幕下标数组，或叠加字幕目标 { kind: 'overlay', segment }。
  function visibleWrapCharPresets() {
    const assMode = MaweSettings.EDITOR_SETTINGS.assMode === true;
    return (AsrEditorUtils.WRAP_CHAR_PRESETS || []).filter(preset => !preset.ass || assMode);
  }
  function addWrapCharsSubmenu(targets, container = MaweDom.ctxmenu) {
    // Store the objects, not their positions. A project switch while the
    // custom dialog is open must not write to a replacement at the same index.
    const selected = MaweState.selection.indices('overlay');
    const overlay = getOverlayTrack()?.segments || [];
    const fromOverlay = targets?.kind === 'overlay';
    if (selected.size && (!fromOverlay || selected.has(overlay.indexOf(targets.segment)))) {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      targets = {
        kind: 'selection',
        main: (fromOverlay ? MaweSelection.activeMainIndices() : targets).map(i => main[i]),
        overlay: [...selected].map(i => overlay[i]),
      };
    }
    const wrapPresets = visibleWrapCharPresets();
    const { wrapper: row, list } = createContextSubmenu('左右添加字符');
    const addListSep = () => {
      const sep = document.createElement('div');
      sep.className = 'sep';
      list.appendChild(sep);
    };
    const presetGroup = (preset) => (preset.sentenceLevel ? 'sentence' : (preset.ass ? 'ass' : 'common'));
    let lastGroup = null;
    wrapPresets.forEach((preset) => {
      const group = presetGroup(preset);
      if (lastGroup !== null && group !== lastGroup) addListSep();
      lastGroup = group;
      const entry = document.createElement('div');
      entry.className = 'item';
      entry.style.cssText = 'padding:5px 10px;border-radius:var(--radius-sm);';
      // 标签与「整句」badge 组合在左侧一个 span 里：.item 是 space-between 布局，
      // 直接铺三个子元素会把 badge 挤到行中央。
      const nameGroup = document.createElement('span');
      nameGroup.style.cssText = 'display:inline-flex;align-items:center;gap:6px;min-width:0;';
      const name = document.createElement('span');
      name.textContent = preset.label;
      nameGroup.appendChild(name);
      if (preset.sentenceLevel) {
        const badge = document.createElement('span');
        badge.className = 'ctxmenu-sentence-badge';
        badge.textContent = MAWE_I18N.t('ui.sentence');
        nameGroup.appendChild(badge);
      }
      entry.appendChild(nameGroup);
      const sample = document.createElement('kbd');
      sample.textContent = `${preset.left}文${preset.right}`;
      entry.appendChild(sample);
      entry.addEventListener('click', (e) => {
        e.stopPropagation();
        MaweDom.ctxmenu.classList.remove('show');
        MaweTextProcess.applyWrapChars(targets, preset.left, preset.right, preset.label, { warnWordTimings: false });
      });
      list.appendChild(entry);
    });
    const custom = document.createElement('div');
    custom.className = 'item';
    custom.style.cssText = 'padding:5px 10px;border-radius:var(--radius-sm);';
    const customName = document.createElement('span');
    customName.textContent = MAWE_I18N.t('ui.custom.2');
    custom.appendChild(customName);
    custom.addEventListener('click', (e) => {
      e.stopPropagation();
      MaweDom.ctxmenu.classList.remove('show');
      MaweTextProcess.openWrapCharsModal(targets);
    });
    list.appendChild(custom);
    container.appendChild(row);
  }


  function showContextMenu(x, y, idx, waveformTimeMs = null, { splitTextMode = null } = {}) {
  ctxLastClickX = x; ctxLastClickY = y;
  MaweDom.ctxmenu.innerHTML = '';
  const passive = MaweState.selection.isPassiveMain(idx);
  if (passive || !MaweSelection.selectedIdxs.has(idx)) {
    MaweSelection.selectOnly(idx, !passive);
    MaweSelection.lastClickedIdx = idx;
  }
  const targetIdxs = MaweSelection.activeMainIndices();
  const isMulti = targetIdxs.length > 1;
  const { wrapper: advanced, list: advancedList } = createContextSubmenu('高级操作', 'word-timing-advanced');
  advancedList.classList.add('word-timing-advanced-list');
  const convertWords = document.createElement('button');
  convertWords.type = 'button';
  convertWords.className = 'item danger';
  convertWords.textContent = MAWE_I18N.t('ui.split.words.into.subtitles');
  convertWords.addEventListener('click', () => {
    MaweDom.ctxmenu.classList.remove('show');
    MaweWordTiming.openConversion(targetIdxs);
  });
  const addAdvancedOverlayConvert = (ids) => {
    const convertOverlay = document.createElement('button');
    convertOverlay.type = 'button';
    convertOverlay.className = 'item';
    convertOverlay.textContent = ids.length > 1 ? `转为叠加字幕 ${ids.length} 条` : MAWE_I18N.t('ui.convert.to.overlay.subtitle');
    convertOverlay.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      convertMainCuesToOverlay(ids);
    });
    advancedList.appendChild(convertOverlay);
  };

  const adjustTime = document.createElement('button');
  adjustTime.type = 'button';
  adjustTime.className = 'item';
  adjustTime.textContent = MAWE_I18N.t('ui.adjust.timing');
  adjustTime.addEventListener('click', () => {
    MaweDom.ctxmenu.classList.remove('show');
    MaweSegmentOps.openSubtitleTimeOffsetModal(targetIdxs);
  });
  advancedList.appendChild(adjustTime);

  function addItem(label, kbd, fn, opts = {}) {
    const it = document.createElement('div');
    it.className = 'item' + (opts.danger ? ' danger' : '') + (opts.disabled ? ' disabled' : '');
    const lbl = document.createElement('span'); lbl.textContent = label;
    const kb = document.createElement('kbd'); kb.textContent = kbd || '';
    if (!kbd) kb.style.visibility = 'hidden';
    it.appendChild(lbl); it.appendChild(kb);
    if (!opts.disabled) it.addEventListener('click', () => { MaweDom.ctxmenu.classList.remove('show'); fn(); });
    MaweDom.ctxmenu.appendChild(it);
  }
  function addSep() {
    const s = document.createElement('div'); s.className = 'sep'; MaweDom.ctxmenu.appendChild(s);
  }

  function addDeleteItem() {
    const extensionTrack = MaweMultiSubtitleCore.multiSubtitleVisible()
      ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
    const extensionIdxs = extensionTrack ? [...MaweSelection.selectedExtensionIdxs] : [];
    const binding = !isMulti && extensionIdxs.length === 1
      ? MaweMultiSubtitleCore.bindingForMainIndex(idx) : null;
    // 单条主字幕及其联选搭档仍属于单项菜单。其他混合选区按实际选中项删除。
    const onlyBoundPartner = binding && binding.target?.track_id === extensionTrack?.id
      && binding.target.segment_id === extensionTrack?.segments[extensionIdxs[0]]?.id;
    if (isMulti || (extensionIdxs.length > 0 && !onlyBoundPartner)) {
      addItem(`删除 ${targetIdxs.length + extensionIdxs.length} 条字幕`, 'Delete', () => {
        MaweSegmentOps.deleteSegments(targetIdxs, extensionIdxs);
      }, { danger: true });
    } else {
      addItem('删除字幕', 'Delete', () => MaweSegmentOps.deleteSegments([idx]), { danger: true });
    }
  }

  // 颜色子菜单：22px 圆点，五列排列；九色时第二行居中错位。
  function addColorSubmenu(targets) {
    const overlay = [...MaweState.selection.indices('overlay')];
    const row = document.createElement('div');
    row.className = 'item';
    row.style.cssText = 'cursor:default;display:block;';
    row.addEventListener('click', e => e.stopPropagation());
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;';
    const lbl = document.createElement('span');
    lbl.textContent = MaweBoot.DATA.annotation_mode === 'speaker' ? MAWE_I18N.t('ui.assign.speaker.slot') : MAWE_I18N.t('ui.mark.color');
    head.appendChild(lbl);
    const rangeHint = document.createElement('kbd');
    rangeHint.textContent = colorRangeHintText();
    rangeHint.style.marginLeft = 'auto';
    head.appendChild(rangeHint);
    row.appendChild(head);
    const swatches = document.createElement('div');
    swatches.className = 'speaker-context-swatches';
    MaweColors.ACTIVE_COLOR_PALETTE.forEach((c, colorIndex) => {
      const sw = document.createElement('button');
      sw.type = 'button';
      const identity = MaweBoot.DATA.speakers?.find(s => s.id === MaweBoot.DATA.speaker_shortcuts?.[String(colorIndex + 1)]);
      const speakerMode = MaweBoot.DATA.annotation_mode === 'speaker';
      const name = identity ? MaweCueElements.speakerName(identity) : MaweCueElements.speakerUi('空槽', 'Empty slot');
      sw.title = speakerMode ? `${name}${identity ? `（${identity.id}）` : ''}${colorShortcutHint(colorIndex + 1)}` : `${MAWE_I18N.translateText(c.label)}${colorShortcutHint(colorIndex + 1)}`;
      sw.style.cssText = `padding:0;width:22px;height:22px;border-radius:50%;background:${speakerMode && identity ? identity.color : c.value};border:1px solid rgba(255,255,255,.25);cursor:pointer;display:inline-block;box-sizing:border-box;flex:0 0 auto;`;
      sw.setAttribute('aria-label', sw.title);
      sw.addEventListener('mouseenter', () => sw.style.transform = 'scale(1.15)');
      sw.addEventListener('mouseleave', () => sw.style.transform = '');
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        MaweDom.ctxmenu.classList.remove('show');
        MaweStickerPicker.assignColor(targets, c.name, overlay);
      });
      if (speakerMode) {
        sw.dataset.speakerProjectContent = '';
        sw.dataset.speakerContextSlot = String(colorIndex + 1);
      }
      swatches.appendChild(sw);
    });
    row.appendChild(swatches);
    MaweDom.ctxmenu.appendChild(row);
    // 「清除颜色」项：仅当选中范围内有颜色时显示
    const hasColorInRange = targets.some(i =>
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i].color_group_id);
    const overlayHasColor = overlay.some(i => getOverlayTrack()?.segments[i]?.color_group_id);
    if (MaweBoot.DATA.annotation_mode === 'color' && (hasColorInRange || overlayHasColor)) {
      addItem('清除颜色', '0', () => MaweStickerPicker.clearColorOnTargets(targets, overlay), { danger: true });
    }
  }

  // 「左右添加字符」子菜单：数据驱动预设 + 自定义输入。插入一律双符号形式；
  // 「单双符号」设置只影响识别/解析，不影响这里插入的内容。
  // ASS 特殊文本格式预设仅在当前工程启用 ASS 字幕模式时展示。
  // 分组：行内 MASS ／ 分隔线 ／ 句级效果（标签缀「整句」胶囊）／ 分隔线 ／ 常驻 +
  // 自定义；组序与组内排序都跟随 WRAP_CHAR_PRESETS 数组序。
  if (!isMulti) {
    // 组 1：拆分与跳转。拆分是字幕行右键菜单的首要动作；按住 Shift 时
    // 换成「渐进拆分」（后半句保留整句原文），再按住 Ctrl/Cmd 换成「复制拆分」。
    const splitLabel = splitTextMode === 'progressive'
      ? '渐进拆分'
      : splitTextMode === 'duplicate'
        ? '复制拆分'
        : Number.isFinite(waveformTimeMs)
          ? '按音频位置拆分'
          : '按文字位置拆分';
    // 菜单快捷键提示从当前可用的拆分绑定派生，改键后保持同步。
    const splitKbd = splitTextMode === 'progressive'
      ? MaweShortcuts.splitVariantLabel('Shift+b')
      : splitTextMode === 'duplicate'
        ? MaweShortcuts.splitVariantLabel('Mod+Shift+b')
        : MaweShortcuts.splitVariantLabel('b');
    addItem(splitLabel, splitKbd, () => splitFromContextMenu(
      idx, x, y, waveformTimeMs, { splitTextMode },
    ));
    if (!splitTextMode) {
      const textEl = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"] .text`);
      const textOffset = !Number.isFinite(waveformTimeMs) && textEl
        ? caretInfoFromPoint(textEl, x, y)?.offset ?? null : null;
      addSplitMergeSubmenu('main', idx, { timeMs: waveformTimeMs, textOffset });
    }
    // 仅「仅选中」模式提供「跳转并播放」——其它两种单击行为本身就会跳转。
    if (MaweSettings.EDITOR_SETTINGS.clickBehavior === 'select-only') {
      addItem('跳转并播放', '', () => {
        seekFromWaveform(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx].start / 1000);
        if (MaweCoreState.player.paused && !MaweMediaPlayback.isSubtitlePlaying) MaweMediaPlayback.togglePlayback();
      });
    }
    // 试听：只播放该字幕自身的时间范围，到终点自动暂停；F 为全局快捷键。
    addItem('试听', 'F', () => {
      const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx];
      MaweMediaPlayback.auditionRange(segment.start, segment.end);
    });
    addSep();
    // 组 2：外观（表情包与颜色）；表情包功能关闭时隐藏分配入口
    const stickersEnabled = MaweSettings.EDITOR_SETTINGS.stickersEnabled !== false;
    if (stickersEnabled) addItem('分配表情包…', 'T', () => MaweStickerPicker.openStickerPicker([idx], false));
    if (stickersEnabled && (AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx].sticker_group_id)) {
      addItem('移除表情包', '', () => {
        MaweStickerPicker.removeStickerCascade(idx);
      }, { danger: true });
    }
    addColorSubmenu(targetIdxs);
    addSpeakerSubmenu(AsrEditorUtils.getMainTrack(MaweBoot.DATA), targetIdxs,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx], 'main');
    if (MaweBoot.DATA.annotation_mode !== 'speaker' && colorGroupHeadIndex(idx) >= 0) {
      addItem('移出颜色组', '', () => detachColorFromGroup(idx));
    }
    addSep();
    // 组 3：状态与删除
    addItem(
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx].disabled ? '启用此条' : '禁用此条',
      altClickHint(),
      () => MaweStickerPicker.toggleDisabled([idx])
    );
    addDeleteItem();
    if (MaweMultiSubtitleCore.multiSubtitleVisible() && MaweMultiSubtitleCore.bindingForMainIndex(idx)) {
      addItem('解绑', 'Shift+G', () => {
        MaweSelection.selectOnly(idx);
        unbindSelectedSubtitlePair();
      });
    }
    // 「左右添加字符」提为顶层菜单行，放「高级操作」上方：预设是高频动作；
    // 叠加轨迁移与字词转换等低频动作仍留在高级操作内。两行同组（账本 #31），
    // 行间不加分隔线，这里只画组前的分隔线。
    addSep();
    addWrapCharsSubmenu(targetIdxs);
    addAdvancedOverlayConvert([idx]);
  } else {
    // 组 1：合并与批量文本操作
    addItem(`合并 ${targetIdxs.length} 条字幕`, 'C', () => mergeSubtitlesFromUser(targetIdxs));
    addItem('替换选中字幕…', '', () => MaweTextProcess.openTextProcessModal({ replaceSelection: targetIdxs }));
    addSep();
    // 组 2：外观（表情包与颜色）；「延长表情包」仅在范围内已有表情包时显示
    const stickersEnabled = MaweSettings.EDITOR_SETTINGS.stickersEnabled !== false;
    const hasStickerInRange = stickersEnabled && targetIdxs.some(i =>
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i].sticker_group_id);
    if (hasStickerInRange) {
      addItem('延长表情包', '', () => MaweStickerPicker.expandStickerTime(targetIdxs));
    }
    if (stickersEnabled) addItem('分配表情包…', 'T', () => MaweStickerPicker.openStickerPicker(targetIdxs, true));
    addColorSubmenu(targetIdxs);
    addSpeakerSubmenu(AsrEditorUtils.getMainTrack(MaweBoot.DATA), targetIdxs,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx], 'main');
    addSep();
    // 组 3：状态与删除
    const _disabledInSel = targetIdxs.filter(i => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i].disabled).length;
    addItem(
      _disabledInSel === targetIdxs.length ? '启用选中' : '禁用选中',
      '',
      () => MaweStickerPicker.toggleDisabled(targetIdxs)
    );
    addDeleteItem();
    addItem('取消选择', `${AsrEditorUtils.modKeyLabel()}+D`, () => MaweSelection.clearSelection());
    // 多选分支同样把「左右添加字符」放顶层、「高级操作」上方。
    addSep();
    addWrapCharsSubmenu(targetIdxs);
    addAdvancedOverlayConvert(targetIdxs);
  }

  appendSubtitleRoleActions(targetIdxs, MaweSelection.activeExtensionIndices(),
    MaweMultiSubtitleCore.getActiveExtensionTrack(), 'main', addSep);
  if (MaweWordTiming.enabled) advancedList.appendChild(convertWords);
  if (MaweAi?.serverAvailable?.() && MaweAi.canFillTiming?.(targetIdxs)) {
    const align = document.createElement('button');
    align.type = 'button';
    align.className = 'item';
    align.textContent = MAWE_I18N.t('ui.ai.lab.fill.missing');
    align.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      MaweAi.fillTiming(targetIdxs);
    });
    advancedList.appendChild(align);
  }
  // 「左右添加字符」与「高级操作」同组不加分隔线（账本 #31）；组前的
  // 分隔线已由上方各分支在 addWrapCharsSubmenu 之前画好。
  MaweDom.ctxmenu.appendChild(advanced);
  addSep();
  addItem(MAWE_I18N?.language === 'en' ? 'Send to external AI…' : '交给外部 AI…', '', () => {
    const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    openAgentTask(targetIdxs.map(i => ({ track_id: track.id, segment_id: track.segments[i].id })));
  });
  // AI 处理分组：功能总开关关闭（或模块缺失）时整组隐藏；单选/多选共用
  // 同一分组，条目由 AI 模块按选中字幕集合构建。
  if (MaweAi?.aiEnabled()) {
    addSep();
    MaweAi.appendContextMenu(MaweDom.ctxmenu, targetIdxs);
  }
  // 调整 ctxmenu 位置（避免溢出）
  MaweDom.ctxmenu.classList.add('show');
  const rect = MaweDom.ctxmenu.getBoundingClientRect();
  let nx = x, ny = y;
  if (x + rect.width > window.innerWidth) nx = window.innerWidth - rect.width - 4;
  if (y + rect.height > window.innerHeight) ny = window.innerHeight - rect.height - 4;
  MaweDom.ctxmenu.style.left = nx + 'px';
  MaweDom.ctxmenu.style.top = ny + 'px';
}



  function showExtensionContextMenu(x, y, index, timeMs = null, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    const segment = track?.segments?.[index];
    if (!segment || !MaweMultiSubtitleCore.multiSubtitleVisible() || MaweSelection.isHiddenDisabled(index, track)) return;
    MaweDom.ctxmenu.innerHTML = '';
    const addItem = (label, fn, danger = false, disabled = false, kbd = '', reason = '请先解绑当前副字幕') => {
      const item = document.createElement('div');
      item.className = `item${danger ? ' danger' : ''}${disabled ? ' disabled' : ''}`;
      const text = document.createElement('span');
      text.textContent = label;
      item.appendChild(text);
      const key = document.createElement('kbd');
      key.textContent = kbd;
      if (!kbd) key.style.visibility = 'hidden';
      item.appendChild(key);
      if (disabled) {
        item.setAttribute('aria-disabled', 'true');
        item.title = reason;
        item.setAttribute('aria-description', MAWE_I18N?.translateText?.(reason) || reason);
      } else item.addEventListener('click', () => {
        MaweDom.ctxmenu.classList.remove('show');
        fn();
      });
      MaweDom.ctxmenu.appendChild(item);
    };
    const binding = MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    addItem('在鼠标位置拆分', () => MaweSplitCore.openExtensionSplitModal(index, timeMs, track), false, false, MaweShortcuts.splitVariantLabel('b'));
    // 被动联选只提示绑定关系。明确右键该行时，只处理点中的一条。
    const active = MaweSelection.activeExtensionIndices();
    const deleteIndices = active.includes(index) ? active.sort((a, b) => a - b) : [index];
    const scope = trackMenuScope('extension', track, deleteIndices);
    addSpeakerSubmenu(track, deleteIndices, segment, 'extension');
    if (!scope.batch) addSplitMergeSubmenu('extension', index, { timeMs, track });
    const contiguous = scope.batch && deleteIndices.every((value, i) => value === deleteIndices[0] + i);
    const addScopedItem = (label, fn, ...options) => addItem(label, scope.guard(fn), ...options);
    addScopedItem(
      '合并副字幕块',
      () => mergeSubtitlesFromUser(deleteIndices, { kind: 'extension', track }),
      false,
      !contiguous,
      'C',
      scope.batch ? '选中的副字幕必须连续' : '请选择至少两个副字幕块',
    );
    addItem(scope.statusLabel, scope.toggle, false, false, scope.batch ? '' : altClickHint());
    addScopedItem(MAWE_I18N?.language === 'en' ? 'Send to external AI…' : '交给外部 AI…', () =>
      openAgentTask(deleteIndices.map(i => ({ track_id: track.id, segment_id: track.segments[i].id }))));
    addScopedItem(deleteIndices.length > 1 ? `删除 ${deleteIndices.length} 条副字幕` : '删除副字幕',
      () => MaweSegmentOps.deleteExtensionSegments(deleteIndices, track), true, false, 'Delete');
    appendSubtitleRoleActions(active.includes(index) ? MaweSelection.activeMainIndices() : [],
      deleteIndices, track, 'extension', () => {
        const sep = document.createElement('div');
        sep.className = 'sep';
        MaweDom.ctxmenu.appendChild(sep);
      });
    const alignIndices = alignmentIndices(index);
    if (alignIndices.some(i => MaweMultiSubtitleCore.bindingForExtensionIndex(i, track))) {
      const batch = alignIndices.length > 1;
      const alignLabel = MAWE_I18N.language === 'en'
        ? (batch ? 'Align selected secondary subtitles to primary' : 'Align to primary subtitle')
        : (batch ? '将选中的副字幕对齐到主字幕' : '对齐主字幕时间范围');
      addItem(alignLabel, menuAlignmentAction(alignIndices, track), false, false, 'H');
    }
    if (binding) addItem('解绑', () => {
      MaweSelection.selectOnlyExtension(index);
      unbindSelectedSubtitlePair();
    }, false, false, 'Shift+G');
    if (binding) {
      // 一对一关系已经存在时，必须先解绑，避免用户误以为点击后会静默换绑。
      addItem('重新绑定需先解绑', null, false, true);
    } else {
      if (MaweSelection.selectedIdxs.size === 1) {
        addItem('与选中的主字幕绑定', () => {
          // 右键不会触发副字幕的普通 pointerdown；先补上副轨选择，
          // 再复用顶部「绑定」操作。这里是用户明确保留主字幕后发起的绑定，
          // 因此保留主字幕选区，作为有意的直接绑定/替换入口。
          MaweSelection.selectOnlyExtension(index, track, true, true);
          bindSelectedSubtitlePair();
        }, false, false, 'G');
      }
      // 即使当前还保留着一条主字幕选区，也保留自动匹配入口，方便按时间
      // 选择最早的未绑定主字幕；明确绑定选中项则使用上面的入口。
      addItem('绑定到主字幕', () => beginPendingExtensionBinding(index, track), false, false, 'G');
    }
    MaweDom.ctxmenu.classList.add('show');
    const rect = MaweDom.ctxmenu.getBoundingClientRect();
    MaweDom.ctxmenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
    MaweDom.ctxmenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
  }



  function showGapContextMenu(x, y, index) {
    const gap = MaweGapRemoveData.getGapRemoveGaps()[index];
    if (!gap) return;
    MaweDom.ctxmenu.innerHTML = '';
    const addItem = (label, fn, { danger = false } = {}) => {
      const item = document.createElement('div');
      item.className = 'item' + (danger ? ' danger' : '');
      const text = document.createElement('span');
      text.textContent = label;
      item.appendChild(text);
      item.addEventListener('click', () => {
        MaweDom.ctxmenu.classList.remove('show');
        fn();
      });
      MaweDom.ctxmenu.appendChild(item);
    };
    addItem(gap.removed === false ? '移除区段' : '恢复区段', () => MaweGapRemoveUi.toggleGapRemoved(index));
    const separator = document.createElement('div');
    separator.className = 'sep';
    MaweDom.ctxmenu.appendChild(separator);
    addItem('清理空隙', () => MaweGapRemoveUi.clearGap(index), { danger: true });

    MaweDom.ctxmenu.classList.add('show');
    const rect = MaweDom.ctxmenu.getBoundingClientRect();
    MaweDom.ctxmenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
    MaweDom.ctxmenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
  }



  function closeContextMenuOnOutsidePointerDown(event) {
    if (!MaweDom.ctxmenu.contains(event.target)) MaweDom.ctxmenu.classList.remove('show');
  }

  MaweContextMenus = Object.freeze({
    addWrapCharsSubmenu,
    findWaveformCueAtTime,
    showWaveformBlankMenu,
    get ctxLastClickX() { return ctxLastClickX; },
    set ctxLastClickX(v) { ctxLastClickX = v; },
    get ctxLastClickY() { return ctxLastClickY; },
    set ctxLastClickY(v) { ctxLastClickY = v; },
    showContextMenu,
    addSpeakerSubmenu,
    showExtensionContextMenu,
    trackMenuScope,
    showGapContextMenu,
    addSplitMergeSubmenu,
    // AI 等模块需要在字幕菜单里追加自己的子菜单时复用同一套交互
    // （hover 展开、互斥、越界修正）。
    createContextSubmenu,
    closeContextMenuOnOutsidePointerDown
  });

}

// 叠加字幕块的右键菜单：转为主字幕 / 删除。叠加轨不参与拆分合并与绑定。
export function showOverlayContextMenu(x, y, index) {
  const overlay = getOverlayTrack();
  const segment = overlay?.segments?.[index];
  if (!segment) return;
  // 主轨同时间段已有字幕时，转回去会产生主轨重叠，置灰禁用；
  // 只把该条叠加段的时间范围与主轨比对，相邻贴合（端点相接）不算占用。
  const mainOccupied = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.some((main) =>
    Number(main?.start) < Number(segment?.end) && Number(main?.end) > Number(segment?.start));
  MaweDom.ctxmenu.innerHTML = '';
  const addItem = (label, fn, opts = {}) => {
    const it = document.createElement('div');
    it.className = 'item' + (opts.danger ? ' danger' : '') + (opts.disabled ? ' disabled' : '');
    const lbl = document.createElement('span');
    lbl.textContent = label;
    it.appendChild(lbl);
    // 与其他菜单的 addItem 一致：禁用项只置灰，不绑定点击行为。
    if (!opts.disabled) {
      it.addEventListener('click', () => { MaweDom.ctxmenu.classList.remove('show'); fn(); });
    }
    MaweDom.ctxmenu.appendChild(it);
  };
  const addSep = () => {
    const sep = document.createElement('div');
    sep.className = 'sep';
    MaweDom.ctxmenu.appendChild(sep);
  };
  const selectedOverlay = MaweState.selection.indices('overlay');
  const speakerTargets = selectedOverlay.has(index) ? [...selectedOverlay] : [index];
  const scope = MaweContextMenus.trackMenuScope('overlay', overlay, speakerTargets);
  const activeMain = selectedOverlay.has(index) ? MaweSelection.activeMainIndices() : [];
  addItem(scope.batch ? '编辑此条文本' : '编辑文本', () => {
    setCuePanelTarget('overlay', index);
    // 与波形双击一致：弹出快速编辑气泡（从字幕列表菜单打开时先滚动定位）；
    // 气泡无法锚定时回退聚焦字幕面板文本框。
    MaweCoreState.waveformEditor?.revealTime(Number(segment.start), true);
    if (MaweCoreState.waveformEditor?.openCueQuickEditAtIndex) {
      MaweCoreState.waveformEditor.openCueQuickEditAtIndex(
        'overlay', index, () => focusCuePanelText(index, 'overlay'));
    } else {
      focusCuePanelText(index, 'overlay');
    }
  });
  if (MaweSettings.EDITOR_SETTINGS.clickBehavior === 'select-only') {
    addItem('跳转并播放', () => {
      seekFromWaveform(segment.start / 1000);
      if (MaweCoreState.player.paused && !MaweMediaPlayback.isSubtitlePlaying) MaweMediaPlayback.togglePlayback();
    });
  }
  // 试听：只播放该叠加字幕自身的时间范围，到终点自动暂停。
  addItem('试听', () => MaweMediaPlayback.auditionRange(segment.start, segment.end));
  MaweContextMenus.addSplitMergeSubmenu('overlay', index, { track: overlay });
  addItem('拆分此叠加字幕', () => MaweSplitCore.openOverlaySplitModal(index, null));
  addItem(scope.batch ? '仅将此条转为主字幕' : '转为主字幕', () => convertOverlayCueToMain(index), { disabled: mainOccupied });
  addSep();
  // 组 2：外观（表情包与颜色），交互与主字幕菜单对齐（1~5 快捷键同源）。
  // 表情包功能总开关关闭时隐藏分配入口，工程数据保留。
  const stickersEnabled = MaweSettings.EDITOR_SETTINGS.stickersEnabled !== false;
  if (stickersEnabled) {
    const grouped = segment.sticker_group_id && overlay.segments.some(cue =>
      cue !== segment && cue.sticker_group_id === segment.sticker_group_id);
    const label = grouped ? '更换此组表情包…' : (scope.batch ? '仅为此条分配表情包…' : '分配表情包…');
    addItem(label, scope.guard(() => MaweStickerPicker.openStickerPicker([index], false, { overlay: true })));
    if (segment.sticker_group_id) {
      addItem(scope.batch ? '仅移除此条表情包' : '移除表情包', scope.guard(() => clearOverlaySticker(index)));
    }
  }
  addItem(MAWE_I18N?.language === 'en' ? 'Send to external AI…' : '交给外部 AI…', scope.guard(() =>
    openAgentTask(speakerTargets.map(i => ({ track_id: overlay.id, segment_id: overlay.segments[i].id })))));
  MaweContextMenus.addWrapCharsSubmenu({ kind: 'overlay', segment });
  addSep();
  MaweContextMenus.addSpeakerSubmenu(overlay, speakerTargets, segment, 'overlay');
  const colorRow = document.createElement('div');
  colorRow.className = 'item';
  colorRow.style.cssText = 'cursor:default;display:block;';
  colorRow.addEventListener('click', (e) => e.stopPropagation());
  const colorHead = document.createElement('div');
  colorHead.style.cssText = 'display:flex;align-items:center;';
  const colorLabel = document.createElement('span');
  colorLabel.textContent = MaweBoot.DATA.annotation_mode === 'speaker' ? MAWE_I18N.t('ui.assign.speaker.slot') : MAWE_I18N.t('ui.mark.color');
  colorHead.appendChild(colorLabel);
  const colorRangeHint = document.createElement('kbd');
  colorRangeHint.textContent = colorRangeHintText();
  colorRangeHint.style.marginLeft = 'auto';
  colorHead.appendChild(colorRangeHint);
  colorRow.appendChild(colorHead);
  const swatches = document.createElement('div');
  swatches.className = 'speaker-context-swatches';
  MaweColors.ACTIVE_COLOR_PALETTE.forEach((c, colorIndex) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    const identity = MaweBoot.DATA.speakers?.find(s => s.id === MaweBoot.DATA.speaker_shortcuts?.[String(colorIndex + 1)]);
    const speakerMode = MaweBoot.DATA.annotation_mode === 'speaker';
    const name = identity ? MaweCueElements.speakerName(identity) : MaweCueElements.speakerUi('空槽', 'Empty slot');
    swatch.title = speakerMode ? `${name}${identity ? `（${identity.id}）` : ''}${colorShortcutHint(colorIndex + 1)}` : `${MAWE_I18N.translateText(c.label)}${colorShortcutHint(colorIndex + 1)}`;
    swatch.style.cssText = `padding:0;width:22px;height:22px;border-radius:50%;background:${speakerMode && identity ? identity.color : c.value};border:1px solid rgba(255,255,255,.25);cursor:pointer;display:inline-block;box-sizing:border-box;flex:0 0 auto;`;
    swatch.setAttribute('aria-label', swatch.title);
    swatch.addEventListener('mouseenter', () => swatch.style.transform = 'scale(1.15)');
    swatch.addEventListener('mouseleave', () => swatch.style.transform = '');
    swatch.addEventListener('click', (e) => {
      e.stopPropagation();
      MaweDom.ctxmenu.classList.remove('show');
      scope.guard(() => {
        if (MaweBoot.DATA.annotation_mode === 'speaker') {
          const refs = speakerTargets.filter(i => overlay.segments[i])
            .map(i => ({ track_id: overlay.id, segment_id: overlay.segments[i].id }));
          MaweSpeakerLabels.assignShortcut(refs, colorIndex + 1);
        } else if (activeMain.length) MaweStickerPicker.assignColor(activeMain, c.name, speakerTargets);
        else assignOverlayColor(speakerTargets, c.name);
      })();
    });
    if (speakerMode) {
      swatch.dataset.speakerProjectContent = '';
      swatch.dataset.speakerContextSlot = String(colorIndex + 1);
    }
    swatches.appendChild(swatch);
  });
  colorRow.appendChild(swatches);
  MaweDom.ctxmenu.appendChild(colorRow);
  if (MaweBoot.DATA.annotation_mode === 'color' && (speakerTargets.some(i => overlay.segments[i]?.color_group_id)
      || activeMain.some(i => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i]?.color_group_id))) {
    addItem('清除颜色', scope.guard(() => activeMain.length
      ? MaweStickerPicker.clearColorOnTargets(activeMain, speakerTargets)
      : clearOverlayColorOnTargets(speakerTargets)), { danger: true });
  }
  addSep();
  // 组 3：状态与删除（Alt+点击波形块亦可切换，此处为菜单入口）
  addItem(scope.statusLabel, scope.toggle);
  addSep();
  const deleteLabel = scope.batch ? '删除选中的叠加字幕' : '删除此叠加字幕';
  addItem(deleteLabel, scope.guard(() => deleteOverlayCues(speakerTargets)), { danger: true });
  MaweDom.ctxmenu.classList.add('show');
  const rect = MaweDom.ctxmenu.getBoundingClientRect();
  let nx = x, ny = y;
  if (x + rect.width > window.innerWidth) nx = window.innerWidth - rect.width - 4;
  if (y + rect.height > window.innerHeight) ny = window.innerHeight - rect.height - 4;
  MaweDom.ctxmenu.style.left = nx + 'px';
  MaweDom.ctxmenu.style.top = ny + 'px';
}
