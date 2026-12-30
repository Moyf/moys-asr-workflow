import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { getCurrentCuePanelTarget } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MawePreviewGeometry } from '../media/editor-preview-geometry.js';
import { MaweStickerOverlay } from '../media/editor-sticker-overlay.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweAppearance } from './editor-appearance.js';
import { MaweColors } from './editor-colors.js';
import { MaweAssFontAliases } from './editor-wiring-ass-font-aliases.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
export let MaweFontGeometryWiring;
import { getAssBuiltinFontSuggestions } from './editor-wiring-ass-storage.js';
import { scheduleAssSubtitlePreviewRefresh } from '../media/editor-ass-preview-refresh.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function initFontGeometryWiring() {
const { assStyleFontOptions, assStyleFontToggle, assStyleForm, subtitleFontFamilyInput, subtitleFontFamilyOptions, subtitleFontFamilyToggle } = getMaweDomPanels();

// === 字幕预览几何（preview.subtitle）===
// 归一化 {x,y,width,height} 存于 DATA.preview.subtitle。纯钳制/归一化逻辑在
// AsrEditorUtils（已单测）；这里只负责 DOM 应用、指针/键盘手势、每手势一条撤销、脏标记。


// 启动早期生成的自定义字体选项先用原始名称占位；共享工具层就绪后立即统一本地化。
MaweFontGeometryWiring = Object.freeze({
  rebuildSubtitleFontFamilyOptions,
  rebuildAssFontNameOptions,
});


MaweAppearance.relabelSubtitleFontFamilyOptions();




















// Only an explicit option selection emits mawe-font-commit. The text box
// is also the search field, but its native input/change never saves settings.
function createFontFamilyCombobox({ input, toggle, options, getEntries, allowCustom = false }) {
  if (!input || !options) return { refresh() {}, setOpen() {} };
  let open = false;
  let entries = [];
  let activeIndex = -1;
  let committed = '';
  let query = '';
  let composing = false;
  const picker = options.parentElement;
  const normalize = (value) => value.trim().toLocaleLowerCase();
  function optionId(index) {
    return options.id ? `${options.id}-option-${index}` : `font-combobox-option-${index}`;
  }
  function positionPanel() {
    const rect = input.getBoundingClientRect();
    const margin = 8;
    const viewportHeight = window.innerHeight;
    const cap = Math.max(120, Math.min(280, Math.round(viewportHeight * 0.4)));
    const spaceBelow = viewportHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUp = spaceBelow < Math.min(cap, 140) && spaceAbove > spaceBelow;
    options.style.left = `${Math.round(rect.left)}px`;
    options.style.width = `${Math.round(rect.width)}px`;
    if (openUp) {
      options.style.top = 'auto';
      options.style.bottom = `${Math.round(viewportHeight - rect.top + 2)}px`;
      options.style.maxHeight = `${Math.max(120, Math.min(cap, spaceAbove))}px`;
    } else {
      options.style.bottom = 'auto';
      options.style.top = `${Math.round(rect.bottom + 2)}px`;
      options.style.maxHeight = `${Math.max(120, Math.min(cap, spaceBelow))}px`;
    }
  }
  function outsidePointer(event) {
    if (!picker?.contains(event.target) && !options.contains(event.target)) setOpen(false);
  }
  /** @param {'addEventListener'|'removeEventListener'} method */
  function listenWhileOpen(method) {
    window[method]('resize', positionPanel);
    document[method]('scroll', positionPanel, true);
    document[method]('pointerdown', outsidePointer, true);
  }
  function setActive(index, { scroll = false } = {}) {
    activeIndex = entries.length && index >= 0 ? Math.max(0, Math.min(index, entries.length - 1)) : -1;
    Array.from(options.children).forEach((child, childIndex) => {
      child.classList?.toggle('active', childIndex === activeIndex);
    });
    if (activeIndex >= 0) {
      input.setAttribute('aria-activedescendant', optionId(activeIndex));
      if (scroll) options.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }
  function render() {
    entries = AsrEditorUtils.filterFontFamilyOptions(
      AsrEditorUtils.mergeFontFamilyOptions(getEntries()),
      query,
    );
    const typed = query.trim();
    const selected = normalize(committed);
    const preferred = typed ? normalize(typed) : selected;
    // Match before appending the custom action, which requires explicit selection.
    const exactIndex = entries.findIndex((entry) => normalize(entry.label) === preferred);
    if (allowCustom && typed && preferred !== selected && exactIndex < 0) {
      entries = [...entries, { label: typed, custom: true }];
    }
    options.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('span');
      empty.className = 'font-combobox-empty';
      empty.textContent = MAWE_I18N.t('ui.no.matching.fonts');
      options.append(empty);
    }
    entries.forEach((entry, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.tabIndex = -1;
      option.id = optionId(index);
      option.className = 'font-combobox-option';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(!entry.custom && normalize(entry.label) === selected));
      const useName = MAWE_I18N.t('ui.font.use.name');
      option.textContent = entry.custom ? `${useName}：${entry.label}` : entry.label;
      option.addEventListener('click', () => selectEntry(index));
      options.append(option);
    });
    const firstMatch = entries.findIndex((entry) => !entry.custom);
    setActive(typed && exactIndex < 0 ? firstMatch : exactIndex, { scroll: true });
    if (activeIndex < 0) options.scrollTop = 0;
  }
  function selectEntry(index) {
    const entry = entries[index];
    if (!entry || input.disabled || composing) return;
    const changed = normalize(entry.label) !== normalize(committed);
    if (changed) committed = entry.label;
    setOpen(false);
    if (changed) input.dispatchEvent(new Event('mawe-font-commit', { bubbles: true }));
  }
  function setOpen(next, previousValue = input.value) {
    if (next === open || (next && input.disabled)) return;
    open = next;
    input.setAttribute('aria-expanded', String(open));
    if (open) {
      committed = previousValue;
      query = '';
      if (options.parentElement !== document.body) document.body.appendChild(options);
      positionPanel();
      options.hidden = false;
      listenWhileOpen('addEventListener');
      render();
    } else {
      input.value = committed;
      query = '';
      entries = [];
      setActive(-1);
      listenWhileOpen('removeEventListener');
      options.hidden = true;
      if (picker && options.parentElement !== picker) picker.appendChild(options);
    }
  }
  function moveActive(step) {
    if (!open) {
      setOpen(true);
      if (activeIndex >= 0) return;
    }
    if (!entries.length) return;
    setActive(activeIndex < 0 ? (step > 0 ? 0 : entries.length - 1) : activeIndex + step, { scroll: true });
  }
  function updateQuery() {
    if (!open && document.activeElement !== input) return;
    if (!open) setOpen(true, committed);
    query = input.value;
    render();
  }
  input.addEventListener('focus', () => {
    setOpen(true);
    input.select();
  });
  input.addEventListener('click', () => {
    if (!open) setOpen(true);
    if (!query) input.select();
  });
  input.addEventListener('blur', () => {
    setOpen(false);
    composing = false;
  });
  options.addEventListener('mousedown', (event) => event.preventDefault());
  input.addEventListener('beforeinput', () => setOpen(true));
  input.addEventListener('compositionstart', () => {
    setOpen(true);
    composing = true;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    if (open) updateQuery();
  });
  input.addEventListener('input', (event) => {
    if (!composing && !event.isComposing) updateQuery();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex >= 0) selectEntry(activeIndex);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  });
  if (toggle) {
    toggle.addEventListener('mousedown', (event) => event.preventDefault());
    toggle.addEventListener('click', () => {
      if (open) {
        setOpen(false);
      } else {
        setOpen(true);
        input.focus();
        input.select();
      }
    });
  }
  return {
    refresh() {
      if (open && !composing) render();
    },
    setOpen,
  };
}

function subtitleFontFamilyComboboxEntries() {
  const entries = AsrEditorUtils.SUBTITLE_FONT_FAMILY_PRESETS.map((preset) => {
    const label = MaweAppearance.subtitleFontFamilyPresetLabel(preset);
    return { value: label, label };
  });
  MaweAppearance.subtitleLocalFontFamilies.forEach((family) => {
    const label = MaweAppearance.subtitleFontFamilyDisplayName(family);
    entries.push({ value: label, label });
  });
  return entries;
}
function assFontNameComboboxEntries() {
  const entries = [];
  // 服务端别名表条目（value=label=canonical，aliases 参与搜索）放在内置建议
  // 之前：merge 按 label 去重保留先出现项，与内置建议同名时保留带别名的版本。
  // 本机扫描结果与别名表按名字归并——扫描名命中别名表任一名字时不单列。
  const aliasNames = new Set();
  MaweAssFontAliases?.entries?.().forEach((entry) => {
    if (!entry?.canonical) return;
    entries.push({ value: entry.canonical, label: entry.canonical, aliases: entry.names });
    (entry.names || []).forEach((name) => aliasNames.add(String(name).toLocaleLowerCase()));
  });
  getAssBuiltinFontSuggestions().forEach((name) => entries.push({ value: name, label: name }));
  MaweAppearance.subtitleLocalFontFamilies.forEach((family) => {
    if (aliasNames.has(family.toLocaleLowerCase())) return;
    entries.push({ value: family, label: family });
  });
  return entries;
}
function getSubtitleFontFamilyCombobox() {
  if (!getMaweDomPanels().subtitleFontFamilyCombobox) {
    getMaweDomPanels().subtitleFontFamilyCombobox = createFontFamilyCombobox({
      input: subtitleFontFamilyInput,
      toggle: subtitleFontFamilyToggle,
      options: subtitleFontFamilyOptions,
      getEntries: subtitleFontFamilyComboboxEntries,
    });
  }
  return getMaweDomPanels().subtitleFontFamilyCombobox;
}
function getAssFontNameCombobox() {
  if (!getMaweDomPanels().assFontNameCombobox) {
    const assStyleFontNameInput = /** @type {HTMLInputElement} */ (document.getElementById('ass-style-font-name'));
    // 占位符跟随按操作系统选择的 ASS 默认字体，不再固定 Arial。
    if (assStyleFontNameInput) {
      const assDefaultFontName = AsrEditorUtils.ASS_DEFAULT_ASS_STYLE?.fontName;
      if (assDefaultFontName) assStyleFontNameInput.placeholder = assDefaultFontName;
    }
    getMaweDomPanels().assFontNameCombobox = createFontFamilyCombobox({
      input: assStyleFontNameInput,
      toggle: assStyleFontToggle,
      options: assStyleFontOptions,
      getEntries: assFontNameComboboxEntries,
      allowCustom: true,
    });
  }
  return getMaweDomPanels().assFontNameCombobox;
}
function rebuildSubtitleFontFamilyOptions() {
  getSubtitleFontFamilyCombobox().refresh();
}
function rebuildAssFontNameOptions() {
  getAssFontNameCombobox().refresh();
}

// 别名表是启动后异步拉取的：就绪时重建 ASS 字体下拉，让 canonical 条目与
// 归并后的本机扫描结果进入选项列表。
document.addEventListener('mawe:ass-font-aliases-loaded', rebuildAssFontNameOptions);



MaweColors.subtitleColorPaletteNames.forEach((name) => {
  const colorInput = MaweColors.subtitleColorPaletteColorInputs[name];
  const hexInput = MaweColors.subtitleColorPaletteHexInputs[name];
  colorInput?.addEventListener('change', () => {
    MaweColors.setSubtitleColorPaletteValue(name, colorInput.value);
  });
  hexInput?.addEventListener('input', () => {
    if (/^#[0-9a-f]{6}$/iu.test(hexInput.value.trim())) {
      MaweColors.setSubtitleColorPaletteValue(name, hexInput.value);
    }
  });
  hexInput?.addEventListener('change', () => {
    if (!/^#[0-9a-f]{6}$/iu.test(hexInput.value.trim())) {
      hexInput.value = MaweColors.currentSubtitleColorPalette()[name];
      MaweHint.flashHint(MAWE_I18N.t('ui.invalid.color.use.a.hexadecimal.value.in.rrggbb.format'), 'warning');
      return;
    }
    MaweColors.setSubtitleColorPaletteValue(name, hexInput.value);
  });
});

MaweColors.subtitleColorPaletteResetButton?.addEventListener('click', () => {
  MaweSettings.updateEditorSettings({ subtitleColorPalette: { ...MaweColors.COLOR_PALETTE_DEFAULTS } });
  MaweColors.syncSubtitleColorPaletteControls();
  MaweColors.refreshSubtitleColorPalettePresentation();
  MaweHint.flashHint(MAWE_I18N.t('ui.built.in.subtitle.colors.restored'), 'success');
});












MaweAppearance.initializeSubtitleFontFamilyScanner();


// 写回 DATA.preview.subtitle 并刷新 DOM。markDirty=false 用于初次加载，不弄脏工程。


// === 表情包预览几何（preview.sticker）===
// 与字幕预览同一套归一化/钳制逻辑，仅默认值不同（右上角小图）。

// 写回 DATA.preview.sticker 并刷新 DOM。markDirty=false 用于初次加载，不弄脏工程。


// 只有当对应预览开关开启时才允许几何编辑（关闭时字幕盒完全隐藏、表情包盒不拦截指针）。


// --- 指针拖动 / 缩放（Pointer Events），字幕预览与表情包预览共用 ---
  // { pointerId, handle, target, startX, startY, startGeo, rect }









MawePreviewGeometry.bindPreviewBoxPointerEvents(MaweDom.overlayEl, 'subtitle');

// --- 键盘操作（聚焦时），字幕预览与表情包预览共用 ---
// 方向键移动 1%；Shift 加速到 10%；Alt+方向缩放；Enter 切换 editable；Esc 失焦。

MaweDom.overlayEl.addEventListener('keydown', (event) => MawePreviewGeometry.handlePreviewBoxKeydown(event, 'subtitle'));

const isPreviewStageBackground = (target) => target === MaweDom.playerStage || target === MaweDom.playerEmpty
  || (target === MaweCoreState.player && target.tagName === 'VIDEO');
let previewBackgroundPress = null;

// 点击预览框（字幕/表情包）以外的地方：失焦并退出控制点编辑态，调整框随之隐藏。
// 捕获阶段监听，避免其他组件 pointerdown 的 stopPropagation 跳过失焦。
document.addEventListener('pointerdown', (event) => {
  previewBackgroundPress = null;
  if (MawePreviewGeometry.previewGesture) return;
  if (event.button === 0 && isPreviewStageBackground(event.target)) {
    previewBackgroundPress = { hadBoxSelection: false };
  }
  [MaweDom.overlayEl, MaweStickerOverlay.stickerOverlayLayer].forEach((el) => {
    if (el.contains(event.target)) return;
    const focused = document.activeElement === el;
    if (previewBackgroundPress && (focused || el.classList.contains('editable'))) {
      previewBackgroundPress.hadBoxSelection = true;
    }
    el.classList.remove('editable');
    if (focused) el.blur();
  });
}, true);

MaweDom.playerStage.addEventListener('click', (event) => {
  // 取消拖动并释放指针捕获后，click 可能落到舞台。只处理从空白处开始的点击。
  const press = previewBackgroundPress;
  previewBackgroundPress = null;
  if (!press || event.defaultPrevented || event.detail === 0 || !isPreviewStageBackground(event.target)) return;
  const hasCueSelection = getCurrentCuePanelTarget()
    || ['main', 'extension', 'overlay'].some(track => MaweState.selection.indices(track).size > 0);
  if (!hasCueSelection && !press.hadBoxSelection) return;
  // 视频的 click 播放处理器会跳过已消费的点击。
  event.preventDefault();
  MaweSelection.clearSelection();
}, true);

// 播放器缩放时几何以百分比表达，天然自适应；ResizeObserver 仅在盒子越界后回钳。
if (typeof ResizeObserver === 'function') {
  const previewResizeObserver = new ResizeObserver(() => {
    MawePreviewGeometry.applyPreviewGeometryToDom(MaweAppearance.getPreviewGeometry());
    scheduleAssSubtitlePreviewRefresh();
  });
  previewResizeObserver.observe(MaweDom.playerStage);
}
}
