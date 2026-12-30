import { isModalOpen, isDialogModalOpen, isShortcutRecordingTarget, resolveEvent } from './editor-shortcuts.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSelection } from './editor-selection.js';
import { MaweState } from '../state/editor-state.js';
import { commitCuePanelEdit, getCurrentCuePanelTarget } from './editor-cue-panel.js';
export let MaweWordTiming;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { clearSelection as clearCueSelection, selectOnly } from './editor-selection.js';
import { syncTimelineGroupRanges } from './editor-text-cleanup.js';
import { timelineTimingAdapter } from './editor-timeline.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 字词时间码：字词对齐数据与行渲染。
export function initMaweWordTiming() {
  let enabled = false, selection = null, conversionTarget = null, modeRevision = 0;
  const ui = (zh, en) => MAWE_I18N?.language === 'en' ? en : (MAWE_I18N?.translateText?.(zh) ?? zh);
  const dialog = () => /** @type {HTMLDialogElement} */ (document.getElementById('word-conversion-dialog'));
  const refresh = () => MaweCoreState.waveformEditor?.refreshCueOverlay();
  const clock = () => timelineTimingAdapter();
  const conversionFingerprint = plan => JSON.stringify([plan, MaweMultiSubtitleCore.getMultiSubtitleState()?.bindings]);

  function clearSelection() {
    if (!selection) return;
    selection = null;
    MaweCoreState.waveformEditor?.content.querySelectorAll('.waveform-word-block.selected')
      .forEach(block => block.classList.remove('selected'));
  }
  function getSelection(segment) {
    if (selection && (!AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.includes(selection.segment)
        || selection.segment.items !== selection.items || selection.segment.text !== selection.text)) clearSelection();
    return selection?.segment === segment ? selection.indices : new Set();
  }
  function setEnabled(value) {
    modeRevision++;
    MaweCoreState.waveformEditor?.cancelWordDrag();
    enabled = Boolean(value);
    clearSelection();
    const toggle = /** @type {HTMLInputElement} */ (document.getElementById('word-timing-toggle'));
    if (toggle) toggle.checked = enabled;
    syncQuickToggle();
    MaweCoreState.waveformEditor?.pane.classList.toggle('word-timing-mode', enabled);
    // 启用/关闭时切到字词码预设的行高与每行长度（关闭恢复原设置）。
    const rendered = MaweDisplaySettings?.syncWordTimingWaveformSettings?.(enabled);
    if (!rendered) refresh();
  }
  function setEnabledByUser(value, event) {
    const wave = MaweCoreState.waveformEditor;
    const target = value && !enabled && event.isTrusted
      ? getCurrentCuePanelTarget() : null;
    setEnabled(value);
    if (!wave || target?.kind !== 'main' || wave.isSegmentHiddenForDisplay(target.segment)) return;
    const revision = modeRevision;
    window.requestAnimationFrame(() => {
      const current = getCurrentCuePanelTarget();
      if (revision !== modeRevision || !enabled || MaweCoreState.waveformEditor !== wave
          || current?.kind !== 'main' || current.segment !== target.segment || current.index !== target.index
          || !MaweState.selection.indices('main').has(target.index)
          || wave.isSegmentHiddenForDisplay(target.segment)
          || AsrEditorUtils.getWordTimingEntries(target.segment, clock()).length) return;
      const viewport = wave.scroll.getBoundingClientRect();
      const matchingBlock = [...wave.content.querySelectorAll(
        `.waveform-cue-block[data-track="main"][data-idx="${target.index}"]`,
      )].some(block => {
        if (!block.getClientRects().length || window.getComputedStyle(block).visibility !== 'visible') return false;
        const rect = block.getBoundingClientRect();
        return rect.right > Math.max(0, viewport.left) && rect.left < Math.min(window.innerWidth, viewport.right)
          && rect.bottom > Math.max(0, viewport.top) && rect.top < Math.min(window.innerHeight, viewport.bottom);
      });
      if (matchingBlock) MaweHint.flashContextHintOnce('word-timing-missing-on-cue',
        '这句没有可显示的字词时间码，仍可调整整句。');
    });
  }

  // 波形工具栏的「字词」按钮与项目设置镜像开关由模板可选提供；不存在时零开销。
  function syncQuickToggle() {
    const quick = document.getElementById('word-timing-quick-toggle');
    if (quick) {
      quick.classList.toggle('active', enabled);
      quick.setAttribute('aria-pressed', String(enabled));
    }
    const mirror = /** @type {HTMLInputElement} */ (document.getElementById('project-word-timing-toggle'));
    if (mirror && mirror.checked !== enabled) mirror.checked = enabled;
  }
  function reset() {
    setEnabled(false);
    conversionTarget = null;
    if (dialog()?.open) dialog().close();
  }
  function select(index, itemIndex, event = {}) {
    commitCuePanelEdit();
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
    if (!segment) return;
    const entries = AsrEditorUtils.getWordTimingEntries(segment, clock());
    if (!entries.some(e => e.index === itemIndex)) return;
    const previous = getSelection(segment);
    const same = selection?.segment === segment;
    if (!same) selection = { segment, items: segment.items, text: segment.text, indices: new Set(), anchor: itemIndex };
    if (event.shiftKey && same) {
      const from = Math.min(selection.anchor, itemIndex), to = Math.max(selection.anchor, itemIndex);
      selection.indices = new Set(entries.filter(e => e.index >= from && e.index <= to).map(e => e.index));
    } else if (event.ctrlKey || event.metaKey) {
      selection.indices = new Set(previous);
      if (selection.indices.has(itemIndex)) selection.indices.delete(itemIndex);
      else selection.indices.add(itemIndex);
      selection.anchor = itemIndex;
    } else if (!previous.has(itemIndex)) {
      selection.indices = new Set([itemIndex]);
      selection.anchor = itemIndex;
    }
    selectOnly(index);
    MaweSelection.lastClickedIdx = index;
    refresh();
  }
  function previewItems(segment, items) {
    segment.items = items;
    if (selection?.segment === segment) selection.items = items;
  }
  // 等长替换（改错别字）时同步 items 文字；在文本提交点调用，与文字同一命令快照。
  // quietMismatch 供仍然逐键处理的旧调用路径抑制重复提示。
  function syncTextChange(segment, previousText, { quietMismatch = false, manual = false } = {}) {
    if (!segment || typeof segment.text !== 'string') return;
    const result = AsrEditorUtils.planWordTimingTextSync(segment, previousText);
    if (manual && previousText !== segment.text) {
      const word = result?.details?.length === 1 ? result.details[0] : null;
      document.dispatchEvent(new CustomEvent('mawe:manual-correction', { detail: { segment, previousText, word } }));
    }
    if (!result) {
      if (!quietMismatch && previousText !== segment.text && Array.isArray(segment.items) && segment.items.length
          && !AsrEditorUtils.wordCharRanges(segment.text, segment.items)) {
        MaweHint.flashHint(ui(
          '句文本与字词无法对应，已保留原字词时间码；请在字幕列表核对。',
          'The sentence and timed words do not match. Original word timings were kept; review the subtitle in the list.',
        ), 'warning');
      }
      return;
    }
    if (result.items) {
      segment.items = result.items;
      if (selection?.segment === segment) selection.items = result.items;
      const details = Array.isArray(result.details) ? result.details : [];
      // 提示条空间有限：超过 3 处只展示前 3 处并以「等」收尾。
      const shown = details.slice(0, 3).map(d => `[${d.before} -> ${d.after}]`).join(' ');
      const more = details.length > 3 ? ' 等' : '';
      const suffix = details.length ? `（共${result.changed}处：${shown}${more}）` : `（${result.changed} 处）`;
      MaweHint.flashHint(ui(
        `已同步字词时间码文字${suffix}`,
        `Synced timed text labels (${result.changed}: ${shown}${more})`,
      ), 'success');
    } else if (result.warn && !quietMismatch) {
      MaweHint.flashHint(ui(
        `字词无法可靠对应改动 [${result.before} -> ${result.after}]，已保留原字词时间码；请在字幕列表核对。`,
        `Timed words cannot be reliably mapped to [${result.before} -> ${result.after}]. Original timings were kept; review the subtitle in the list.`,
      ), 'warning');
    }
  }
  function merge() {
    if (!enabled || !selection || !getSelection(selection.segment).size) return false;
    const segment = selection.segment;
    const items = AsrEditorUtils.mergeWordTimingItems(segment, [...selection.indices], clock());
    if (!items) {
      MaweHint.flashHint(ui('请选择同一句内连续且说话人一致的字词块', 'Select consecutive timed text blocks with the same speaker in one sentence'), 'warning');
      return false;
    }
    MaweCommands.run(ui('合并字词块', 'Merge timed text blocks'), () => {
      segment.items = items;
      MaweMultiSubtitleCore.markMainSegmentsDirty([segment]);
      clearSelection();
    }, { captureView: true, invalidate: { cueList: true } });
    MaweDom.ctxmenu.classList.remove('show');
    return true;
  }
  function auditionWords(segment, indices) {
    const timing = clock();
    const entries = AsrEditorUtils.getWordTimingEntries(segment, timing)
      .filter(entry => indices.includes(entry.index));
    if (!entries.length) return;
    MaweMediaPlayback.auditionRange(timing.toMs(entries[0].start), timing.toMs(entries[entries.length - 1].end));
  }
  function showMenu(x, y, index, itemIndex) {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
    if (!getSelection(segment).has(itemIndex)) select(index, itemIndex);
    const menu = MaweDom.ctxmenu;
    menu.replaceChildren();
    const indices = [...getSelection(segment)];
    // 试听放菜单最上方：字词核对场景下最高频的动作。
    const audition = document.createElement('div');
    audition.className = 'item';
    const auditionLabel = document.createElement('span');
    auditionLabel.textContent = ui('试听', 'Audition');
    audition.appendChild(auditionLabel);
    const auditionKbd = document.createElement('kbd');
    auditionKbd.textContent = 'F';
    audition.appendChild(auditionKbd);
    audition.addEventListener('click', () => {
      menu.classList.remove('show');
      auditionWords(segment, indices);
    });
    menu.append(audition);
    const entry = document.createElement('div');
    entry.className = 'item';
    const entryLabel = document.createElement('span');
    entryLabel.textContent = ui('合并选中的字词块', 'Merge selected timed text blocks');
    entry.appendChild(entryLabel);
    const entryKbd = document.createElement('kbd');
    entryKbd.textContent = 'C';
    entry.appendChild(entryKbd);
    if (!AsrEditorUtils.mergeWordTimingItems(segment, indices, clock())) entry.classList.add('disabled');
    else entry.addEventListener('click', () => { menu.classList.remove('show'); merge(); });
    menu.append(entry);
    menu.classList.add('show');
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - rect.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, innerHeight - rect.height - 4))}px`;
  }

  function conversionPlan() {
    if (!conversionTarget || conversionTarget.project !== AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) return null;
    const indices = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment, index) => conversionTarget.ids.includes(segment.id) ? index : -1).filter(i => i >= 0);
    return AsrEditorUtils.planWordTimingConversion(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, indices, clock(), {
      reservedSegments: [...AsrEditorUtils.iterSegments(MaweBoot.DATA)],
      // 转换产物对跨行 MASS 对做两侧补齐（账本 #21），预览与确认同一计划。
      rule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    });
  }
  function renderConversion() {
    const plan = conversionPlan();
    const bindings = MaweMultiSubtitleCore.getMultiSubtitleState()?.bindings || [];
    const ids = new Set(plan?.conversions.map(c => c.id) || []);
    const count = bindings.filter(binding => ids.has(binding.source?.segment_id)).length;
    document.getElementById('word-conversion-summary').textContent = ui(
      `将转换${plan?.conversions.length || 0}句，生成${plan?.generatedCount || 0}条新的字幕（跳过${plan?.skipped.length || 0}句，解除${count}个副字幕绑定）`,
      `Convert ${plan?.conversions.length || 0} sentences into ${plan?.generatedCount || 0} new subtitles (skip ${plan?.skipped.length || 0} sentences and unlink ${count} secondary subtitles)`,
    );
    const reasons = {
      missing: ui('没有有效字词时间码', 'No valid timed text blocks'),
      timing: ui('字词时间越界、重叠或无效', 'Invalid, overlapping or out-of-sentence word timings'),
      text: ui('文字未被完整覆盖或无法对应', 'Text is not fully covered or cannot be matched'),
      unchanged: ui('已经是对应单个 item 的字幕', 'Already matches a single item'),
    };
    const list = document.getElementById('word-conversion-skipped');
    list.replaceChildren();
    plan?.skipped.forEach(row => {
      const item = document.createElement('li');
      item.textContent = ui(`第 ${row.index + 1} 句：${reasons[row.reason]}`, `Sentence ${row.index + 1}: ${reasons[row.reason]}`);
      list.append(item);
    });
    /** @type {HTMLButtonElement} */ (document.getElementById('word-conversion-confirm')).disabled = !plan?.conversions.length;
    return plan;
  }
  function openConversion(indices) {
    commitCuePanelEdit();
    MaweCoreState.waveformEditor?.cancelWordDrag();
    conversionTarget = { project: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, ids: indices.map(i => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i]?.id).filter(Boolean) };
    conversionTarget.fingerprint = conversionFingerprint(renderConversion());
    dialog().showModal();
  }
  function confirmConversion() {
    commitCuePanelEdit();
    const plan = renderConversion();
    if (!plan?.conversions.length) return;
    // Review an updated preview rather than silently converting changed targets.
    if (conversionTarget.fingerprint !== conversionFingerprint(plan)) {
      conversionTarget.fingerprint = conversionFingerprint(plan);
      MaweHint.flashHint(ui('请检查转换预览后再次确认', 'Review the updated conversion preview and confirm again'), 'warning');
      return;
    }
    MaweCommands.run(ui('字词拆成字幕', 'Split words into subtitles'), () => {
      clearCueSelection({ commitCuePanel: false });
      clearSelection();
      MaweMultiSubtitleCore.removeBindingsForSegmentIds(plan.conversions.map(c => c.id), []);
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...plan.segments);
      syncTimelineGroupRanges();
      MaweMultiSubtitleCore.markMainSegmentsDirty(plan.conversions.flatMap(c => c.segments));
      MaweMultiSubtitleCore.syncBindingOffsets();
      MaweCuePanelState.currentCuePanelIdx = -1;
      MaweCuePanelState.resetCuePanelEditState({ discard: true });
    }, { captureView: true, invalidate: { cueList: true, preview: 'update' } });
    dialog().close();
    conversionTarget = null;
  }
  function bind() {
    document.getElementById('word-timing-toggle')?.addEventListener('change', event => setEnabledByUser(/** @type {HTMLInputElement} */ (event.target).checked, event));
    document.getElementById('word-timing-quick-toggle')?.addEventListener('click', event => setEnabledByUser(!enabled, event));
    // Q：全局切换字词时间码（与波形设置/工具栏按钮互为镜像）。
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'q' && event.key !== 'Q') return;
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat) return;
      if (isModalOpen()) return;
      if (dialog()?.open) return;
      const target = /** @type {HTMLElement} */ (event.target);
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (MaweCoreState.waveformEditor?.wordDrag) return;
      if (!document.getElementById('word-timing-quick-toggle')
        && !document.getElementById('word-timing-toggle')) return;
      event.preventDefault();
      setEnabledByUser(!enabled, event);
    });
    document.getElementById('word-conversion-cancel')?.addEventListener('click', () => dialog().close());
    document.getElementById('word-conversion-confirm')?.addEventListener('click', confirmConversion);
    // Native close is queued; it may arrive after a new preview has opened.
    dialog()?.addEventListener('close', () => { if (!dialog().open) conversionTarget = null; });
  }
    // Capture before subtitle hotkeys: unsupported actions cannot hit the parent cue.
  document.addEventListener('keydown', event => {
    // Word selection is behind any modal; its physical C/F and capture guards
    // must not consume or act on the modal's original keyboard event.
    if (dialog()?.open) { event.stopImmediatePropagation(); return; }
    if (isDialogModalOpen()) return;
    if (!enabled || /** @type {Element} */ (event.target).closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const waveform = MaweCoreState.waveformEditor;
    // The shortcut recorder runs later in capture order. Let it receive the
    // physical key instead of executing word-selection commands behind it.
    if (!waveform?.wordDrag && isShortcutRecordingTarget(event)) return;
    const physicalKey = event.key.toLowerCase();
    const physicalClipboard = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
      && ['c', 'v', 'x'].includes(physicalKey);
    // Preserve native clipboard operations while preventing parent editor
    // commands from acting on the same physical key during word interactions.
    if (physicalClipboard && (waveform?.wordDrag || selection && getSelection(selection.segment).size)) {
      event.stopImmediatePropagation();
      return;
    }
    const effective = resolveEvent(event);
    const key = String(effective.key || '').toLowerCase();
    if (waveform?.wordDrag) {
      if (key === 'escape' || ((effective.ctrlKey || effective.metaKey) && ['z', 'y'].includes(key))) {
        event.preventDefault(); event.stopImmediatePropagation(); waveform.cancelWordDrag();
      } else if (!['alt', 'control', 'meta', 'shift', 'j', 'k', 'l', ' '].includes(key)) {
        // Finish or cancel the gesture before running another project command.
        event.preventDefault(); event.stopImmediatePropagation();
      }
      return;
    }
    if (key === 'escape' && MaweDom.ctxmenu.classList.contains('show')) {
      event.preventDefault(); event.stopImmediatePropagation(); MaweDom.ctxmenu.classList.remove('show'); return;
    }
    if (!selection || !getSelection(selection.segment).size) return;
    // Contextual word-selection commands keep their documented physical keys,
    // while parent subtitle commands must be guarded by the effective remap.
    const fixedWordChord = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (fixedWordChord && physicalKey === 'f' && !event.shiftKey
        && !event.repeat && !MaweDom.ctxmenu.classList.contains('show')) {
      event.preventDefault(); event.stopImmediatePropagation();
      auditionWords(selection.segment, [...selection.indices]);
      return;
    }
    if (fixedWordChord && physicalKey === 'c') {
      event.preventDefault(); event.stopImmediatePropagation(); merge();
      return;
    }
    if ((effective.ctrlKey || effective.metaKey) && key === 'a' && !effective.shiftKey && !effective.altKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      selection.indices = new Set(AsrEditorUtils.getWordTimingEntries(selection.segment, clock()).map(e => e.index));
      refresh();
    } else if (key === 'escape') {
      event.preventDefault(); event.stopImmediatePropagation(); clearSelection(); refresh();
    } else if (['delete', 'backspace', 'b', 'n', 'r', 'enter', 'g', 'h', 't', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
      'arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)
        || key === 'c'
        || (['z', 'x'].includes(key) && !effective.ctrlKey && !effective.metaKey && !effective.altKey && !effective.shiftKey)
        || (['a', 'd', 'w', 's'].includes(key) && (effective.altKey || effective.shiftKey))) {
      event.preventDefault(); event.stopImmediatePropagation();
    } else if (['a', 'd', 'w', 's', 'home', 'end'].includes(key)) {
      clearSelection(); refresh();
    }
  }, true);
  document.addEventListener('pointerdown', event => {
    if (!/** @type {Element} */ (event.target).closest?.('.waveform-word-block, .waveform-word-boundary, #ctxmenu') && !MaweCoreState.waveformEditor?.wordDrag) clearSelection();
  }, true);
  MaweWordTiming = Object.freeze({ get enabled() { return enabled; }, setEnabled, setEnabledByUser, reset, bind,
    select, getSelection, clearSelection, previewItems, merge, showMenu, openConversion, syncTextChange });
}

export function setEnabledByUser(...args) { return MaweWordTiming.setEnabledByUser(...args); }
export function setEnabled(...args) { return MaweWordTiming.setEnabled(...args); }
export function reset(...args) { return MaweWordTiming.reset(...args); }
export function bind(...args) { return MaweWordTiming.bind(...args); }
export function select(...args) { return MaweWordTiming.select(...args); }
export function getSelection(...args) { return MaweWordTiming.getSelection(...args); }
export function clearSelection(...args) { return MaweWordTiming.clearSelection(...args); }
export function previewItems(...args) { return MaweWordTiming.previewItems(...args); }
export function merge(...args) { return MaweWordTiming.merge(...args); }
export function showMenu(...args) { return MaweWordTiming.showMenu(...args); }
export function openConversion(...args) { return MaweWordTiming.openConversion(...args); }
export function syncTextChange(...args) { return MaweWordTiming.syncTextChange(...args); }
