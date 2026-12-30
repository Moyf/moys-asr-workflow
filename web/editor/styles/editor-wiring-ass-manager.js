import { cueStyleUpdates, cueStyleUsage } from '../../shared/utils/cue-styles.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweBurnVideoExport } from '../io/editor-wiring-burn-video.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MawePreviewGeometry } from '../media/editor-preview-geometry.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { syncTrackControls } from '../state/editor-project-settings.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSettingsPanels } from '../ui/editor-settings-panels.js';
import { MaweAppearance } from './editor-appearance.js';
import { MaweAssCanvas } from './editor-wiring-ass-canvas.js';
import { MaweAssFrame } from './editor-wiring-ass-frame.js';
import { MaweFontGeometryWiring } from './editor-wiring-font-geometry.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
export let MaweAssManagerWiring;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { getAssStyleLibrary, isAssStyleLibraryReady, hasAssStyleLibraryLoaded, canEditAssStyleLibrary, incrementAssStyleLibraryRevision,
  setAssStyleLibrary, updateAssStyleLibrarySummary, scheduleAssStyleLibrarySave,
  loadAssStyleLibrary, persistAssStyleLibrary } from './editor-wiring-ass-storage.js';

const managerService = {};

export function assStyleLibraryUsesServerStorage() { return managerService.usesServerStorage(); }
export function setAssStyleLibraryStatus(text, state) { managerService.setStatus(text, state); }
export function syncAssStyleManager(options) { managerService.sync(options); }
export function initializeProjectStyles(options) { return managerService.initializeProjectStyles(options); }

export function initAssManagerWiring() {
const {
  assColorSpeakerHint,
  assColorStyleRow,
  assColorStyleSelect,
  assDefaultProfileSelect,
  assInlineTextSettings,
  assInlineTextTitle,
  assInlineTextToggles,
  assModeToggle,
  assProfileBuiltinBadge,
  assProfileCount,
  assProfileDeleteSlot,
  assProfileExtensionStyleField,
  assProfileExtensionStyleSelect,
  assProfileForm,
  assProfileFormTitle,
  assProfileList,
  assProfileNewButton,
  assProfilePreviewSummary,
  assProfileStyleSelect,
  assSrtDefaultStyleSelect,
  assStyleBuiltinBadge,
  assStyleCount,
  assStyleDeleteButton,
  assStyleDeleteSlot,
  assStyleDragHandle,
  assStyleDuplicateButton,
  assStyleEditorEmpty,
  assStyleFontToggle,
  assStyleForm,
  assStyleFormTitle,
  assStyleLibraryPathHint,
  assStyleLibraryStatus,
  assStyleList,
  assStyleLocalFontScanButton,
  assStyleManagerOpenButton,
  assStyleNewButton,
  assStylePreviewModeHint,
  assStylePreviewSample,
  assStyleProjectHint,
  assStyleProjectUpdateButton,
  assStyleResetButton,
  assStyleSaveButton,
  assStyleSettingsLink,
  assStyleSrtHint,
  assStyleWindow,
  assStyleWindowClose,
  assStyleWindowCloseFooter,
  extensionAssStyleEditButton,
  extensionAssStyleFields,
  extensionAssStyleSelect,
  extensionSubtitleCssFields,
  mainAssStyleEditButton,
  mainAssStyleFields,
  mainAssStyleSelect,
  mainSubtitleCssFields,
  subtitleColorAssModeHint,
  subtitleStyleAssModeHint,
} = getMaweDomPanels();



const ASS_STYLE_WINDOW_POSITION_KEY = 'moy.asr.ass_style.window.v1';
let assStyleManagerSelection = { kind: 'style', id: 'ass' };
let assProjectStyleTrackId = null;
let assProjectStyleEpoch = null;
let assProjectStyleInvalid = false;
/** @type {string | (() => string)} */
let assStyleLibraryStatusText = '';
let assStyleLibraryStatusState = 'idle';

function assStyleLibraryUsesServerStorage() {
  return Boolean(MaweBoot.SERVER_CONFIG?.assStylesUrl);
}

function setAssStyleLibraryStatus(text, state = 'idle') {
  assStyleLibraryStatusText = text;
  assStyleLibraryStatusState = state;
  updateAssStyleLibraryStatus();
}

function updateAssStyleProjectHint() {
  if (!assStyleProjectHint) return;
  const updates = cueStyleUpdates(MaweBoot.DATA, getAssStyleLibrary());
  const count = updates.reduce((total, update) => total + update.count, 0);
  assStyleProjectHint.textContent = count === 1
    ? MAWE_I18N.t('editor.styles.differOne')
    : MAWE_I18N.t('editor.styles.differ', count);
  assStyleProjectHint.hidden = count === 0;
  if (assStyleProjectUpdateButton) {
    assStyleProjectUpdateButton.hidden = count === 0;
  }
}

assStyleProjectUpdateButton?.addEventListener('click', () => {
  if (!canEditAssStyleLibrary()) return;
  const updates = cueStyleUpdates(MaweBoot.DATA, getAssStyleLibrary());
  if (!updates.length) return;
  MaweCommands.run('更新工程内单句样式', command => {
    for (const { entry, style } of updates) entry.style = assStyleManagerClone(style);
    command.commit({ cueList: true, preview: 'update' });
  });
  syncAssStyleManager();
});

function updateAssStyleLibraryStatus() {
  if (!assStyleLibraryStatus) return;
  const usesServerStorage = assStyleLibraryUsesServerStorage();
  const fallback = usesServerStorage
    ? (isAssStyleLibraryReady() ? MAWE_I18N.t('ui.synced.with.user.level.config') : MAWE_I18N.t('ui.using.a.local.copy.not.synced.yet'))
    : MAWE_I18N.t('ui.saved.only.in.this.browser.portable.mode');
  assStyleLibraryStatus.textContent = typeof assStyleLibraryStatusText === 'function'
    ? assStyleLibraryStatusText() : assStyleLibraryStatusText || fallback;
  assStyleLibraryStatus.dataset.state = !usesServerStorage && assStyleLibraryStatusState === 'success'
    ? 'local' : assStyleLibraryStatusState;
  if (assStyleLibraryPathHint) {
    let pathHint = MAWE_I18N.t('ui.not.synced.with.the.server.yet.check.the.current');
    if (!usesServerStorage) {
      pathHint = MAWE_I18N.t('ui.portable.editor.saves.only.to.this.browser.open.it');
    } else if (isAssStyleLibraryReady()) {
      pathHint = MAWE_I18N.t('ui.saved.to.local.user.level.config.shared.by.launcher.2');
    } else if (!canEditAssStyleLibrary()) {
      pathHint = assStyleLibraryStatusState === 'pending' ? '' : MAWE_I18N.t('ui.the.local.library.has.not.been.loaded.reload.it');
    }
    assStyleLibraryPathHint.textContent = pathHint;
  }
  updateAssStyleProjectHint();
}

function assStyleManagerClone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
}

function assStyleManagerId(prefix, items) {
  const existing = new Set((Array.isArray(items) ? items : []).map((item) => String(item?.id || '')));
  let id = '';
  do {
    id = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  } while (existing.has(id));
  return id.slice(0, 64);
}

function projectStyleTarget() {
  if (!assProjectStyleTrackId || assProjectStyleInvalid) return null;
  const track = assProjectStyleEpoch === MaweState.projectEpoch
    ? (MaweBoot.DATA.tracks || []).find(item => item.id === assProjectStyleTrackId) : null;
  if (!track) assProjectStyleInvalid = true;
  return track || null;
}

function selectedAssStyle() {
  const track = projectStyleTarget();
  if (assProjectStyleTrackId) return track ? AsrEditorUtils.resolveTrackStyle(MaweBoot.DATA, track, getAssStyleLibrary()).style : null;
  const id = assStyleManagerSelection.kind === 'style' ? assStyleManagerSelection.id : '';
  return AsrEditorUtils.assStyleForId(getAssStyleLibrary(), id || 'ass');
}

function selectedAssProfile() {
  const id = assStyleManagerSelection.kind === 'profile' ? assStyleManagerSelection.id : '';
  return AsrEditorUtils.assProfileForId(getAssStyleLibrary(), id || 'ass');
}

function assStyleManagerSetSelection(kind, id) {
  const collection = kind === 'profile' ? getAssStyleLibrary().assProfiles : getAssStyleLibrary().styles;
  const item = (Array.isArray(collection) ? collection : []).find((candidate) => candidate?.id === id);
  if (!item) return;
  assProjectStyleTrackId = null;
  assStyleManagerSelection = { kind, id };
  syncAssStyleManager({ force: true });
}

function defaultAssEntry(kind, id) {
  // 重置恢复出厂默认值：三个内置样式各用专属默认，内置 ASS 方案连同逐句动画。
  return kind === 'style'
    ? {
        default: AsrEditorUtils.ASS_DEFAULT_STYLE,
        ass: AsrEditorUtils.ASS_DEFAULT_ASS_STYLE,
        'ass-extension': AsrEditorUtils.ASS_DEFAULT_EXTENSION_STYLE,
      }[id]
    : AsrEditorUtils.ASS_DEFAULT_PROFILE;
}

function renderAssEntryName(node, kind, item, label = item.name) {
  // Even a built-in entry can be renamed. Only its factory name is UI copy.
  const original = item.builtin && defaultAssEntry(kind, item.id)?.name === label;
  node.toggleAttribute('data-ass-custom-name', !original);
  node.textContent = label;
}

function appendAssStyleOption(select, item, kind = 'style') {
  if (!select) return;
  const option = new Option('', item.id);
  renderAssEntryName(option, kind, item);
  select.append(option);
}

function updateAssStylePreviewModeHints() {
  const enabled = MaweSettings.EDITOR_SETTINGS.assMode === true;
  const prefix = MAWE_I18N.t('ui.enable.ass.subtitle.mode.to.preview.this.style');
  const status = enabled ? MAWE_I18N.t('ui.currently.enabled') : MAWE_I18N.t('ui.currently.disabled');
  const translated = enabled
    ? MAWE_I18N.t('ui.enable.ass.subtitle.mode.to.preview.this.style.currently.2')
    : MAWE_I18N.t('ui.enable.ass.subtitle.mode.to.preview.this.style.currently');
  /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-ass-style-preview-hint]')).forEach((element) => {
    const prefixElement = element.querySelector('.ass-style-preview-mode-hint-prefix');
    const statusElement = /** @type {HTMLElement | null} */ (element.querySelector('.ass-style-preview-mode-hint-status'));
    if (prefixElement && statusElement) {
      prefixElement.textContent = prefix;
      statusElement.textContent = status;
      statusElement.dataset.assPreviewMode = enabled ? 'enabled' : 'disabled';
    } else {
      element.textContent = translated;
    }
    element.dataset.assPreviewMode = enabled ? 'enabled' : 'disabled';
    element.title = translated;
    element.setAttribute('aria-label', translated);
  });
}

function refreshCueStyleCounts() {
  if (!assStyleList) return;
  const usage = cueStyleUsage(MaweBoot.DATA);
  const counts = new Map();
  for (const entry of MaweBoot.DATA.cue_styles || []) {
    if (entry.library_id) counts.set(entry.library_id, (counts.get(entry.library_id) || 0) + (usage.get(entry.id) || 0));
  }
  const label = MAWE_I18N.t('ui.linked.cues');
  for (const badge of assStyleList.querySelectorAll('[data-cue-usage]')) {
    const count = counts.get(badge.dataset.cueUsage) || 0;
    badge.hidden = !count;
    if (count) badge.textContent = label + ' ' + count;
  }
}

function renderAssStyleList(list, items, kind, selectedId) {
  if (!list) return;
  list.replaceChildren();
  list.setAttribute('aria-busy', 'false');
  // 主样式 = 当前 ASS 导出方案关联的样式；副样式 = 双语字幕启用时的副字幕槽位。
  const mainStyleId = kind === 'style'
    ? String(getAssStyleLibrary().assProfiles?.find((profile) => profile.id === (getAssStyleLibrary().assignments?.assExportProfileId || 'ass'))?.styleId || 'ass')
    : '';
  const extensionStyleId = kind === 'style'
    ? String(getAssStyleLibrary().assignments?.assExtensionStyleId || 'ass-extension')
    : '';
  const extensionActive = kind === 'style' && MaweMultiSubtitleCore.multiSubtitleVisible();
  let rows = Array.isArray(items) ? items : [];
  if (kind === 'style') {
    // 叠加默认继承主样式。单句的快照按 ID 引用库，改过名或内容也仍算引用。
    const referenced = new Set();
    const ids = new Map((MaweBoot.DATA.cue_styles || []).map(entry => [entry.id, entry.library_id || entry.style?.id]));
    for (const track of MaweBoot.DATA.tracks || []) {
      for (const cue of track.segments || []) {
        const styleId = ids.get(cue.cue_style_id) || cue.assStyle?.id;
        if (styleId) referenced.add(styleId);
      }
    }
    // 仅排序显示副本；各组内保持库顺序，不影响下拉框、共享库或导出。
    const rank = (id) => id === mainStyleId ? 0 : extensionActive && id === extensionStyleId ? 1 : referenced.has(id) ? 2 : 3;
    rows = [...rows].sort((a, b) => rank(a.id) - rank(b.id));
  }
  rows.forEach((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.dataset.assSelectionKind = kind;
    button.dataset.assSelectionId = String(item.id || '');
    button.setAttribute('aria-selected', String(item.id || '') === selectedId ? 'true' : 'false');
    const label = document.createElement('span');
    label.className = 'ass-style-list-label';
    renderAssEntryName(label, kind, item, String(item.name || item.id || '未命名'));
    button.append(label);
    const appendBadge = (text, modifier = '') => {
      const badge = document.createElement('span');
      badge.className = `ass-style-list-badge${modifier ? ` ${modifier}` : ''}`;
      badge.textContent = text;
      button.append(badge);
    };
    if (item.id === mainStyleId) appendBadge('主', 'ass-style-list-badge-primary');
    if (extensionActive && item.id === extensionStyleId) appendBadge('副', 'ass-style-list-badge-extension');
    if (kind === 'style') {
      const countBadge = document.createElement('span');
      countBadge.className = 'ass-style-list-badge';
      countBadge.dataset.cueUsage = item.id;
      button.append(countBadge);
    }
    if (item.builtin) appendBadge('内置');
    button.addEventListener('click', () => assStyleManagerSetSelection(kind, item.id));
    list.append(button);
  });
  if (kind === 'style') refreshCueStyleCounts();
}

function assStyleFormValue(field) {
  if (!field) return null;
  if (field.type === 'checkbox') return field.checked;
  if (field.type === 'radio') return field.checked ? field.value : null;
  if (field.type === 'number') return field.value === '' ? null : Number(field.value);
  return field.value;
}

function updateAssStyleManagerLibrary(mutator, { persist = true, recordProjectHistory = true } = {}) {
  if (!canEditAssStyleLibrary()) return;
  const previous = getAssStyleLibrary();
  const next = assStyleManagerClone(getAssStyleLibrary());
  if (!next) return;
  mutator(next);
  incrementAssStyleLibraryRevision();
  setAssStyleLibrary(next, { persistLocal: true });
  const history = MaweHistory.captureSegmentsRecord('更新联动样式');
  const cueUpdates = cueStyleUpdates(MaweBoot.DATA, getAssStyleLibrary(), previous);
  for (const { entry, style } of cueUpdates) entry.style = assStyleManagerClone(style);
  const linkedTracksChanged = AsrEditorUtils.updateLinkedTrackStyles(MaweBoot.DATA, previous, getAssStyleLibrary());
  if (linkedTracksChanged || cueUpdates.length) {
    if (recordProjectHistory) MaweHistory.commitRecord(history);
    MaweState.markProjectDirty();
  }
  if (persist) scheduleAssStyleLibrarySave();
  syncAssStyleManager();
  MawePlaybackLoop.refreshSubtitlePreview?.();
}

function setNestedAssProfileValue(profile, path, value) {
  const [group, field] = String(path || '').split('.', 2);
  if (!group || !field || !profile.animations?.[group]) return;
  profile.animations[group] = { ...profile.animations[group], [field]: value };
}

function updateAssStyleField(field, value) {
  const track = projectStyleTarget();
  if (assProjectStyleTrackId && !track) return;
  if (track) {
    const history = MaweHistory.captureSegmentsRecord('编辑工程样式');
    if (AsrEditorUtils.updateTrackStyle(MaweBoot.DATA, track, { [field]: value })) {
      MaweHistory.commitRecord(history);
      MaweState.markProjectDirty();
      syncAssStyleManager();
      MawePlaybackLoop.refreshSubtitlePreview?.();
    }
    return;
  }
  const styleId = assStyleManagerSelection.kind === 'style' ? assStyleManagerSelection.id : '';
  if (!styleId) return;
  updateAssStyleManagerLibrary((library) => {
    library.styles = library.styles.map((style) => style.id === styleId
      ? { ...style, [field]: value } : style);
  });
}

function updateAssProfileField(path, value) {
  const profileId = assStyleManagerSelection.kind === 'profile' ? assStyleManagerSelection.id : '';
  if (!profileId) return;
  updateAssStyleManagerLibrary((library) => {
    library.assProfiles = library.assProfiles.map((profile) => {
      if (profile.id !== profileId) return profile;
      const next = { ...profile, animations: assStyleManagerClone(profile.animations) };
      if (path === 'name' || path === 'styleId') next[path] = value;
      else setNestedAssProfileValue(next, path, value);
      return next;
    });
  });
}

function syncAssStyleForm(style) {
  if (!assStyleForm) return;
  const canEdit = canEditAssStyleLibrary();
  const safeStyle = AsrEditorUtils.normalizeAssStyle(style);
  const borderBox = Number(safeStyle.borderStyle) === 3;
  for (const [id, text] of [
    ['ass-style-outline-color-label', borderBox ? MAWE_I18N.t('ui.box.color') : MAWE_I18N.t('ui.outline.color')],
    ['ass-style-outline-label', borderBox ? MAWE_I18N.t('ui.box.width') : MAWE_I18N.t('ui.outline.width')],
    ['ass-style-outline-opacity-label', borderBox ? MAWE_I18N.t('ui.box.opacity') : MAWE_I18N.t('ui.outline.opacity')],
  ]) {
    const label = document.getElementById(id);
    if (label) label.textContent = text;
  }
  if (assStyleFormTitle) renderAssEntryName(assStyleFormTitle, 'style', safeStyle,
    assProjectStyleTrackId ? `${safeStyle.name}（工程样式）` : safeStyle.name);
  if (assStyleBuiltinBadge) assStyleBuiltinBadge.hidden = !safeStyle.builtin;
  const isSrtDefault = safeStyle.id === 'default';
  if (assStyleSrtHint) assStyleSrtHint.hidden = !isSrtDefault;
  if (assStylePreviewModeHint) assStylePreviewModeHint.hidden = isSrtDefault;
  assStyleForm.querySelectorAll('[data-ass-style-field]').forEach((field) => {
    field.disabled = !canEdit;
    if (document.activeElement === field) return;
    const value = safeStyle[field.dataset.assStyleField];
    if (field.type === 'checkbox') field.checked = value === true;
    else if (field.type === 'radio') field.checked = String(value) === field.value;
    else if (value !== undefined && value !== null) field.value = String(value);
  });
  // 次色需要同时满足样式库可编辑和当前导出方案开启逐字换色。
  // 放在通用字段同步之后，避免通用的 disabled 状态覆盖此门控。
  const secondaryInput = /** @type {HTMLInputElement | null} */ (document.getElementById('ass-style-secondary-color'));
  const secondaryRow = document.getElementById('ass-style-karaoke-row');
  if (secondaryInput && secondaryRow) {
    const library = getAssStyleLibrary();
    const profileId = library.assignments?.assExportProfileId || 'ass';
    const profile = (library.assProfiles || []).find(item => item?.id === profileId);
    const disabled = !canEdit || profile?.animations?.karaoke?.enabled !== true;
    secondaryInput.disabled = disabled;
    secondaryRow.classList.toggle('is-disabled', disabled);
  }
  const emphasisSection = document.getElementById('ass-style-emphasis-section');
  if (emphasisSection) emphasisSection.hidden = MaweSettings.EDITOR_SETTINGS.assMode !== true;
  const emphasisOptions = document.getElementById('ass-style-emphasis-options');
  if (emphasisOptions) emphasisOptions.hidden = MaweSettings.EDITOR_SETTINGS.assEmphasisSyntax === 'none';
  const smallTextField = document.getElementById('ass-style-small-text-field');
  const largeTextField = document.getElementById('ass-style-large-text-field');
  if (smallTextField) smallTextField.hidden = MaweSettings.EDITOR_SETTINGS.assSmallTextEnabled === false;
  if (largeTextField) largeTextField.hidden = MaweSettings.EDITOR_SETTINGS.assLargeTextEnabled === false;
  if (assStylePreviewSample) {
    // 样例与视频预览共用 Canvas 光栅管线：描边/底框/阴影观感一致。
    // style.fontSize 即样例画布上的字形高度（ascent+descent 语义）。
    MaweAssCanvas?.renderSample(assStylePreviewSample, safeStyle, 'ASS 字幕预览 OwO');
  }
  updateAssStylePreviewModeHints();
}

function syncAssProfileForm(profile) {
  if (!assProfileForm) return;
  const canEdit = canEditAssStyleLibrary();
  const safeProfile = AsrEditorUtils.normalizeAssProfile(profile);
  if (assProfileFormTitle) renderAssEntryName(assProfileFormTitle, 'profile', safeProfile);
  if (assProfileBuiltinBadge) assProfileBuiltinBadge.hidden = !safeProfile.builtin;
  assProfileForm.querySelectorAll('[data-ass-profile-field]').forEach((field) => {
    field.disabled = !canEdit;
    if (document.activeElement === field) return;
    const value = safeProfile[field.dataset.assProfileField];
    if (value !== undefined && value !== null) field.value = String(value);
  });
  assProfileForm.querySelectorAll('[data-ass-animation]').forEach((field) => {
    const path = field.dataset.assAnimation;
    const [group, key] = path.split('.', 2);
    const value = safeProfile.animations?.[group]?.[key];
    if (document.activeElement !== field && value !== undefined) {
      if (field.type === 'checkbox') field.checked = value === true;
      else field.value = String(value);
    }
    // fad / pop 的数值参数供单句标记（`>>…<<`、`{{…}}`）在全局开关关闭时
    // 复用，不随 enabled 联动禁用；fade / move / t 保持开关联动。
    field.disabled = !canEdit || (key !== 'enabled' && group !== 'fad' && group !== 'pop'
      && safeProfile.animations?.[group]?.enabled !== true);
  });
  if (assProfilePreviewSummary) {
    const tags = AsrEditorUtils.assAnimationOverrideTags(safeProfile);
    const style = AsrEditorUtils.assStyleForId(getAssStyleLibrary(), safeProfile.styleId);
    // 逐字换色不是逐句时钟动画，不在 assAnimationOverrideTags 里；摘要按
    // 片段拼接翻译（整串动态拼接无法命中键），未唱颜色提示取自样式次色。
    const tagsLabel = tags || MAWE_I18N.t('ui.no.per.cue.animations');
    const karaokeLabel = safeProfile.animations?.karaoke?.enabled === true
      ? MAWE_I18N.t('ui.word.by.word.colouring.unsung.style.secondary.colour.only') : '';
    const summary = `${style.name} · ${tagsLabel}${karaokeLabel ? ` · ${karaokeLabel}` : ''}`;
    assProfilePreviewSummary.textContent = summary;
  }
}

function syncAssStyleManager({ force = false } = {}) {
  if (!assStyleWindow) return;
  const canEdit = canEditAssStyleLibrary();
  for (const control of [assStyleNewButton, assStyleDuplicateButton, assProfileNewButton, assStyleResetButton, assStyleFontToggle,
    assStyleSaveButton, assSrtDefaultStyleSelect, assDefaultProfileSelect, assProfileExtensionStyleSelect]) {
    if (control) control.disabled = !canEdit;
  }
  setAssStyleLibrary(AsrEditorUtils.normalizeAssStyleLibrary(getAssStyleLibrary()));
  const styles = getAssStyleLibrary().styles || [];
  const profiles = getAssStyleLibrary().assProfiles || [];
  const selectedCollection = assStyleManagerSelection.kind === 'profile' ? profiles : styles;
  if (!selectedCollection.some((item) => item.id === assStyleManagerSelection.id)) {
    assStyleManagerSelection = assStyleManagerSelection.kind === 'profile'
      ? { kind: 'profile', id: profiles[0]?.id || 'ass' }
      : { kind: 'style', id: styles[0]?.id || 'ass' };
  }
  if (assStyleCount) assStyleCount.textContent = String(styles.length);
  if (assProfileCount) assProfileCount.textContent = String(profiles.length);
  updateAssStyleLibrarySummary();
  const projectTrack = projectStyleTarget();
  const selectedStyleId = assProjectStyleTrackId
    ? (projectTrack && AsrEditorUtils.resolveTrackStyle(MaweBoot.DATA, projectTrack, getAssStyleLibrary()).libraryStyle?.id) || ''
    : (assStyleManagerSelection.kind === 'style' ? assStyleManagerSelection.id : '');
  renderAssStyleList(assStyleList, styles, 'style', selectedStyleId);
  renderAssStyleList(assProfileList, profiles, 'profile', assStyleManagerSelection.kind === 'profile' ? assStyleManagerSelection.id : '');
  if (assSrtDefaultStyleSelect) {
    const active = getAssStyleLibrary().assignments?.srtBurnStyleId || 'default';
    assSrtDefaultStyleSelect.replaceChildren();
    styles.forEach((style) => appendAssStyleOption(assSrtDefaultStyleSelect, style));
    assSrtDefaultStyleSelect.value = active;
  }
  if (assDefaultProfileSelect) {
    const active = getAssStyleLibrary().assignments?.assExportProfileId || 'ass';
    assDefaultProfileSelect.replaceChildren();
    profiles.forEach((profile) => appendAssStyleOption(assDefaultProfileSelect, profile, 'profile'));
    assDefaultProfileSelect.value = active;
  }
  // 副字幕样式入口随多重字幕开合显隐：现在挂在方案表单里，与主字幕样式并排。
  const extensionSlotVisible = MaweMultiSubtitleCore.multiSubtitleVisible();
  if (assProfileExtensionStyleField) assProfileExtensionStyleField.hidden = !extensionSlotVisible;
  if (assProfileExtensionStyleSelect) {
    assProfileExtensionStyleSelect.replaceChildren();
    styles.forEach((style) => appendAssStyleOption(assProfileExtensionStyleSelect, style));
    assProfileExtensionStyleSelect.value = getAssStyleLibrary().assignments?.assExtensionStyleId || 'ass-extension';
  }
  if (assProfileStyleSelect) {
    const selectedProfile = selectedAssProfile();
    assProfileStyleSelect.replaceChildren();
    styles.forEach((style) => appendAssStyleOption(assProfileStyleSelect, style));
    assProfileStyleSelect.value = selectedProfile.styleId;
  }
  const isStyle = assStyleManagerSelection.kind === 'style';
  const staleProjectStyle = Boolean(assProjectStyleTrackId && !projectTrack);
  if (assStyleEditorEmpty) assStyleEditorEmpty.hidden = !staleProjectStyle && selectedCollection.length > 0;
  if (assStyleForm) assStyleForm.hidden = !isStyle || staleProjectStyle;
  if (assProfileForm) assProfileForm.hidden = isStyle;
  const deleteSlot = isStyle ? assStyleDeleteSlot : assProfileDeleteSlot;
  if (deleteSlot && assStyleDeleteButton && assStyleDeleteButton.parentElement !== deleteSlot) {
    deleteSlot.append(assStyleDeleteButton);
    if (assStyleResetButton) deleteSlot.append(assStyleResetButton);
  }
  if (assStyleDeleteButton) {
    const selected = selectedCollection.find((item) => item.id === assStyleManagerSelection.id);
    // 内置条目右上角显示「重置」（恢复默认值）；「删除当前」只对自定义条目生效。
    const builtin = selected?.builtin === true;
    assStyleDeleteButton.hidden = builtin;
    assStyleDeleteButton.disabled = !canEdit || !selected;
    assStyleDeleteButton.title = MAWE_I18N.t('ui.delete.current.entry');
    if (assStyleResetButton) {
      assStyleResetButton.hidden = !builtin;
      assStyleResetButton.title = MAWE_I18N.t('ui.restore.this.built.in.entry.to.its.defaults');
    }
    if (assProjectStyleTrackId) {
      assStyleDeleteButton.hidden = true;
      if (assStyleResetButton) assStyleResetButton.hidden = true;
    }
  }
  if (isStyle) { if (!staleProjectStyle) syncAssStyleForm(selectedAssStyle()); }
  else syncAssProfileForm(selectedAssProfile());
  updateAssStyleLibraryStatus();
  // 样式库变化后，设置页「字幕样式」里的 ASS 样式选择器同步刷新。
  syncSubtitleStyleAssControls();
  syncTrackControls?.();
  if (force) assStyleWindow.querySelector('.ass-style-editor')?.scrollTo({ top: 0 });
}

function createAssStyle() {
  if ((getAssStyleLibrary().styles || []).length >= 65) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.style.limit.has.been.reached.65'), 'warning');
    return;
  }
  const id = assStyleManagerId('style', getAssStyleLibrary().styles);
  updateAssStyleManagerLibrary((library) => {
    library.styles.push({
      ...assStyleManagerClone(AsrEditorUtils.ASS_DEFAULT_ASS_STYLE),
      id, name: '新样式', builtin: false,
    });
  }, { persist: false });
  scheduleAssStyleLibrarySave();
  assStyleManagerSetSelection('style', id);
}

function duplicateAssStyle() {
  const source = selectedAssStyle();
  if (!source || (getAssStyleLibrary().styles || []).length >= 65) {
    MaweHint.flashHint(MAWE_I18N.t('ui.cannot.duplicate.the.style.the.limit.has.been.reached'), 'warning');
    return;
  }
  const id = assStyleManagerId('style', getAssStyleLibrary().styles);
  updateAssStyleManagerLibrary((library) => {
    library.styles.push({ ...assStyleManagerClone(source), id, name: `${source.name} 副本`, builtin: false });
  }, { persist: false });
  scheduleAssStyleLibrarySave();
  assStyleManagerSetSelection('style', id);
}

function duplicateAssProfile() {
  const source = selectedAssProfile();
  if (!source || (getAssStyleLibrary().assProfiles || []).length >= 64) {
    MaweHint.flashHint(MAWE_I18N.t('ui.cannot.duplicate.the.profile.the.limit.has.been.reached'), 'warning');
    return;
  }
  const id = assStyleManagerId('profile', getAssStyleLibrary().assProfiles);
  updateAssStyleManagerLibrary((library) => {
    library.assProfiles.push({
      ...assStyleManagerClone(source),
      id, name: `${source.name} 副本`, builtin: false,
    });
  }, { persist: false });
  scheduleAssStyleLibrarySave();
  assStyleManagerSetSelection('profile', id);
}

function createAssProfile() {
  if ((getAssStyleLibrary().assProfiles || []).length >= 64) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.ass.profile.limit.64.has.been.reached'), 'warning');
    return;
  }
  const id = assStyleManagerId('profile', getAssStyleLibrary().assProfiles);
  updateAssStyleManagerLibrary((library) => {
    library.assProfiles.push({
      ...assStyleManagerClone(AsrEditorUtils.ASS_DEFAULT_PROFILE),
      id, name: '新 ASS 方案', builtin: false,
      animations: assStyleManagerClone(AsrEditorUtils.ASS_DEFAULT_ANIMATIONS),
    });
  }, { persist: false });
  scheduleAssStyleLibrarySave();
  assStyleManagerSetSelection('profile', id);
}

function resetSelectedAssEntry() {
  const { kind, id } = assStyleManagerSelection;
  const defaults = defaultAssEntry(kind, id);
  if (!defaults) return;
  if (!editorDialogs.confirm(`确定将「${defaults.name}」恢复为默认值吗？`)) return;
  updateAssStyleManagerLibrary((library) => {
    // assStyleManagerClone 是深拷贝，动画等嵌套对象一并还原。
    const restored = assStyleManagerClone(defaults);
    if (kind === 'profile') {
      library.assProfiles = library.assProfiles.map((profile) => profile.id === id ? restored : profile);
    } else {
      library.styles = library.styles.map((style) => style.id === id ? restored : style);
    }
  });
  syncAssStyleManager({ force: true });
}

function deleteSelectedAssEntry() {
  const { kind, id } = assStyleManagerSelection;
  const collection = kind === 'profile' ? getAssStyleLibrary().assProfiles : getAssStyleLibrary().styles;
  const item = collection?.find((candidate) => candidate.id === id);
  if (!item || item.builtin) {
    MaweHint.flashHint(MAWE_I18N.t('ui.built.in.entries.cannot.be.deleted.edit.their.parameters'), 'warning');
    return;
  }
  if (!editorDialogs.confirm(`确定删除“${item.name}”吗？`)) return;
  updateAssStyleManagerLibrary((library) => {
    if (kind === 'profile') {
      library.assProfiles = library.assProfiles.filter((profile) => profile.id !== id);
      if (library.assignments.assExportProfileId === id) library.assignments.assExportProfileId = 'ass';
    } else {
      library.styles = library.styles.filter((style) => style.id !== id);
      library.assProfiles = library.assProfiles.map((profile) => ({
        ...profile, styleId: profile.styleId === id ? 'ass' : profile.styleId,
      }));
      if (library.assignments.srtBurnStyleId === id) library.assignments.srtBurnStyleId = 'default';
    }
  });
  assStyleManagerSelection = kind === 'profile' ? { kind: 'profile', id: 'ass' } : { kind: 'style', id: 'ass' };
  syncAssStyleManager({ force: true });
}

function updateAssStyleAssignment(slot, value) {
  updateAssStyleManagerLibrary((library) => {
    library.assignments = { ...(library.assignments || {}), [slot]: value };
  });
  MawePlaybackLoop.refreshSubtitlePreview?.();
}

const assStyleFloatingPanel = MaweFloatingPanel.createFloatingPanel({
  panel: assStyleWindow,
  dragHandle: assStyleDragHandle,
  manageButton: assStyleManagerOpenButton,
  anchorButton: assStyleManagerOpenButton,
  positionKey: ASS_STYLE_WINDOW_POSITION_KEY,
  onOpen: () => {
    assProjectStyleTrackId = null;
    syncAssStyleManager({ force: true });
    void loadAssStyleLibrary({ force: true });
  },
});
MaweState.onProjectDirtyChange(() => {
  if (assStyleFloatingPanel.isOpen()) {
    updateAssStyleProjectHint();
    refreshCueStyleCounts();
  }
});
document.getElementById('ass-frame-style-edit')?.addEventListener('click', () => assStyleFloatingPanel.open());
assStyleWindowClose?.addEventListener('click', () => assStyleFloatingPanel.close());
assStyleWindowCloseFooter?.addEventListener('click', () => assStyleFloatingPanel.close());
assStyleNewButton?.addEventListener('click', createAssStyle);
assStyleDuplicateButton?.addEventListener('click', duplicateAssStyle);
assProfileNewButton?.addEventListener('click', createAssProfile);
assStyleDeleteButton?.addEventListener('click', deleteSelectedAssEntry);
assStyleResetButton?.addEventListener('click', resetSelectedAssEntry);
assStyleSettingsLink?.addEventListener('click', (event) => {
  event.preventDefault();
  MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-subtitle-style');
});
assStyleSaveButton?.addEventListener('click', () => {
  setAssStyleLibraryStatus(
    () => assStyleLibraryUsesServerStorage() ? MAWE_I18N.t('ui.saving.the.user.level.style.library') : MAWE_I18N.t('ui.saving.to.this.browser'),
    'pending',
  );
  void persistAssStyleLibrary();
});
assSrtDefaultStyleSelect?.addEventListener('change', () => updateAssStyleAssignment('srtBurnStyleId', assSrtDefaultStyleSelect.value));
assDefaultProfileSelect?.addEventListener('change', () => updateAssStyleAssignment('assExportProfileId', assDefaultProfileSelect.value));
assProfileExtensionStyleSelect?.addEventListener('change', () => updateAssStyleAssignment('assExtensionStyleId', assProfileExtensionStyleSelect.value));
function projectStyleTrack(role) {
  return (MaweBoot.DATA.tracks || []).find(track => track.role === role) || null;
}

function initializeProjectStyles({ includeInCheckpoint = false } = {}) {
  if (!hasAssStyleLibraryLoaded()) return false;
  const trackIds = new Set((MaweBoot.DATA.tracks || []).filter(track => !track.style).map(track => track.id));
  if (!trackIds.size) return false;
  const profile = AsrEditorUtils.assProfileForId(getAssStyleLibrary(), getAssStyleLibrary().assignments?.assExportProfileId || 'ass');
  const main = AsrEditorUtils.assStyleForId(getAssStyleLibrary(), profile.styleId);
  const secondary = AsrEditorUtils.assStyleForId(getAssStyleLibrary(), getAssStyleLibrary().assignments?.assExtensionStyleId || 'ass-extension');
  const applyDefaults = project => {
    let changed = false;
    for (const track of project.tracks || []) {
      if (track.style || !trackIds.has(track.id)) continue;
      const source = track.role === 'secondary' ? secondary : main;
      if (AsrEditorUtils.applyTrackStyle(project, track, source)) {
        // Only the built-in system font is implicit, including in default styles.
        if (source.fontName === AsrEditorUtils.ASS_DEFAULT_ASS_STYLE.fontName) track.style.font_default = true;
        changed = true;
      }
    }
    return changed;
  };
  const changed = applyDefaults(MaweBoot.DATA);
  if (changed && includeInCheckpoint) MaweState.includeProjectStyleDefaults(applyDefaults);
  return changed;
}

function applyProjectStyleSelection(role, styleId) {
  const track = projectStyleTrack(role);
  const style = getAssStyleLibrary().styles.find(item => item.id === styleId);
  if (!track || !style) return;
  const history = MaweHistory.captureSegmentsRecord('切换工程样式');
  if (AsrEditorUtils.applyTrackStyle(MaweBoot.DATA, track, style)) {
    MaweHistory.commitRecord(history);
    MaweState.markProjectDirty();
    syncAssStyleManager();
    MawePlaybackLoop.refreshSubtitlePreview?.();
  }
}
mainAssStyleSelect?.addEventListener('change', () => applyProjectStyleSelection('main', mainAssStyleSelect.value));
extensionAssStyleSelect?.addEventListener('change', () => applyProjectStyleSelection('secondary', extensionAssStyleSelect.value));
document.getElementById('overlay-ass-style-select')?.addEventListener('change', event => applyProjectStyleSelection('overlay', /** @type {HTMLSelectElement} */ (event.target).value));

function openProjectStyleEditor(role) {
  const track = projectStyleTrack(role);
  const resolved = track && AsrEditorUtils.resolveTrackStyle(MaweBoot.DATA, track, getAssStyleLibrary());
  if (!resolved?.style) return;
  assStyleManagerSelection = { kind: 'style', id: resolved.libraryStyle?.id || getAssStyleLibrary().styles[0]?.id || 'ass' };
  assStyleFloatingPanel.open();
  assProjectStyleTrackId = track.id;
  assProjectStyleEpoch = MaweState.projectEpoch;
  assProjectStyleInvalid = false;
  syncAssStyleManager({ force: true });
}
function saveProjectStyleToLibrary(role) {
  if (!canEditAssStyleLibrary()) return;
  const track = projectStyleTrack(role);
  if (!track) return;
  const history = MaweHistory.captureSegmentsRecord('存回工程样式');
  let result = AsrEditorUtils.saveTrackStyleToLibrary(MaweBoot.DATA, track, getAssStyleLibrary());
  if (result.reason === 'conflict' && editorDialogs.confirm(MAWE_I18N.t('ui.the.library.has.a.style.with.the.same.name'))) {
    result = AsrEditorUtils.saveTrackStyleToLibrary(MaweBoot.DATA, track, getAssStyleLibrary(), { replace: true });
  }
  if (!result.ok) {
    if (result.reason !== 'conflict') MaweHint.flashHint(MAWE_I18N.t('ui.cannot.save.to.the.style.library.check.for.a'), 'warning');
    return;
  }
  updateAssStyleManagerLibrary(library => Object.assign(library, result.library), { recordProjectHistory: false });
  MaweHistory.commitRecord(history);
  MaweState.markProjectDirty();
  MaweHint.flashHint(MAWE_I18N.t('ui.project.style.saved.to.the.style.library'), 'success');
}
document.getElementById('main-ass-style-save-library')?.addEventListener('click', () => saveProjectStyleToLibrary('main'));
document.getElementById('extension-ass-style-save-library')?.addEventListener('click', () => saveProjectStyleToLibrary('secondary'));
mainAssStyleEditButton?.addEventListener('click', () => openProjectStyleEditor('main'));
document.getElementById('ass-special-style-edit')?.addEventListener('click', async () => {
  assStyleFloatingPanel.open();
  await loadAssStyleLibrary({ force: true });
  if (!assStyleWindow.classList.contains('show')) return;
  const profileId = getAssStyleLibrary().assignments?.assExportProfileId || 'ass';
  const profile = getAssStyleLibrary().assProfiles?.find((entry) => entry.id === profileId);
  assStyleManagerSetSelection('style', profile?.styleId || 'ass');
  requestAnimationFrame(() => {
    document.getElementById('ass-style-emphasis-section')?.scrollIntoView({ block: 'start', inline: 'nearest' });
  });
});
extensionAssStyleEditButton?.addEventListener('click', () => openProjectStyleEditor('secondary'));
document.getElementById('overlay-ass-style-edit')?.addEventListener('click', () => openProjectStyleEditor('overlay'));
document.getElementById('overlay-ass-style-save-library')?.addEventListener('click', () => saveProjectStyleToLibrary('overlay'));
// 「读取本机字体」：与设置页共用同一个本机字体扫描；扫描结果进入共享的
// subtitleLocalFontFamilies，ASS 字体下拉在下次展开时即包含这些字体。
assStyleLocalFontScanButton?.addEventListener('click', async () => {
  if (assStyleLocalFontScanButton.disabled) return;
  assStyleLocalFontScanButton.disabled = true;
  try {
    await MaweAppearance.scanSubtitleLocalFonts();
  } finally {
    assStyleLocalFontScanButton.disabled = false;
  }
  MaweFontGeometryWiring.rebuildAssFontNameOptions();
  const hintByState = {
    success: () => MaweHint.flashHint(`已读取 ${MaweAppearance.subtitleFontFamilyScanCount} 种本机字体`, 'success'),
    empty: () => MaweHint.flashHint(MAWE_I18N.t('ui.no.usable.local.fonts.were.returned'), 'warning'),
    unsupported: () => MaweHint.flashHint(MAWE_I18N.t('ui.this.browser.does.not.support.this.feature'), 'warning'),
    denied: () => MaweHint.flashHint(MAWE_I18N.t('ui.permission.to.read.local.fonts.was.not.granted'), 'warning'),
    failed: () => MaweHint.flashHint(MAWE_I18N.t('ui.could.not.read.local.fonts.try.again'), 'warning'),
  };
  hintByState[MaweAppearance.subtitleFontFamilyScanState]?.();
});
// 样式/方案列表右键菜单：设为主/副字幕样式 / 创建副本 / 重命名 / 删除。
function showAssListContextMenu(event, kind) {
  const button = event.target.closest(`[data-ass-selection-kind="${kind}"]`);
  if (!button) return;
  // 阻止冒泡：document 级 contextmenu 监听会关闭非 cue 上的菜单，
  // 不拦截的话刚显示的菜单会立即被吞掉。
  event.preventDefault();
  if (!canEditAssStyleLibrary()) return;
  event.stopPropagation();
  assStyleManagerSetSelection(kind, button.dataset.assSelectionId);
  const collection = kind === 'profile' ? getAssStyleLibrary().assProfiles : getAssStyleLibrary().styles;
  const item = collection?.find((candidate) => candidate.id === button.dataset.assSelectionId);
  if (!item) return;
  MaweDom.ctxmenu.innerHTML = '';
  const addItem = (label, fn, { danger = false, disabled = false } = {}) => {
    const element = document.createElement('div');
    element.className = `item${danger ? ' danger' : ''}${disabled ? ' disabled' : ''}`;
    const text = document.createElement('span');
    text.textContent = label;
    element.appendChild(text);
    if (!disabled) element.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      fn();
    });
    MaweDom.ctxmenu.appendChild(element);
  };
  // 「设为XX」归为第一组；分隔线隔开后的第二组是对条目本身的操作。
  const addSeparator = () => {
    const separator = document.createElement('div');
    separator.className = 'sep';
    MaweDom.ctxmenu.appendChild(separator);
  };
  if (kind === 'style') {
    addItem('设为主字幕样式', () => {
      updateAssStyleManagerLibrary((library) => {
        const profileId = library.assignments?.assExportProfileId || 'ass';
        const profile = (library.assProfiles || []).find((entry) => entry.id === profileId);
        if (profile) profile.styleId = item.id;
      });
    });
    if (MaweMultiSubtitleCore.multiSubtitleVisible()) {
      addItem('设为副字幕样式', () => updateAssStyleAssignment('assExtensionStyleId', item.id));
    }
    addItem('设为 SRT 烧录样式', () => updateAssStyleAssignment('srtBurnStyleId', item.id));
  } else {
    addItem('设为 ASS 导出方案', () => updateAssStyleAssignment('assExportProfileId', item.id));
  }
  addSeparator();
  addItem('创建副本', () => (kind === 'profile' ? duplicateAssProfile() : duplicateAssStyle()));
  addItem('重命名', () => {
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById(kind === 'profile' ? 'ass-profile-name' : 'ass-style-name'));
    if (!input) return;
    input.focus();
    input.select();
    input.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
  addItem('删除', () => deleteSelectedAssEntry(), { danger: true, disabled: item.builtin === true });
  MaweDom.ctxmenu.classList.add('show');
  const rect = MaweDom.ctxmenu.getBoundingClientRect();
  const nx = Math.max(4, Math.min(event.clientX, window.innerWidth - rect.width - 4));
  const ny = Math.max(4, Math.min(event.clientY, window.innerHeight - rect.height - 4));
  MaweDom.ctxmenu.style.left = `${nx}px`;
  MaweDom.ctxmenu.style.top = `${ny}px`;
}
assStyleList?.addEventListener('contextmenu', (event) => showAssListContextMenu(event, 'style'));
assProfileList?.addEventListener('contextmenu', (event) => showAssListContextMenu(event, 'profile'));
assStyleForm?.addEventListener('input', (event) => {
  const field = event.target.closest('[data-ass-style-field]');
  if (!field || field.dataset.assStyleField === 'fontName') return;
  if (field.type === 'radio' && !field.checked) return;
  updateAssStyleField(field.dataset.assStyleField, assStyleFormValue(field));
});
assStyleForm?.addEventListener('change', (event) => {
  const field = event.target.closest('[data-ass-style-field]');
  if (field && field.dataset.assStyleField !== 'fontName' && (field.type !== 'radio' || field.checked)) {
    updateAssStyleField(field.dataset.assStyleField, assStyleFormValue(field));
  }
});
assStyleForm?.addEventListener('mawe-font-commit', (event) => {
  const field = event.target;
  if (field?.id === 'ass-style-font-name') updateAssStyleField('fontName', field.value);
});
assProfileForm?.addEventListener('input', (event) => {
  const field = event.target.closest('[data-ass-profile-field], [data-ass-animation]');
  if (!field) return;
  const path = field.dataset.assProfileField || field.dataset.assAnimation;
  updateAssProfileField(path, assStyleFormValue(field));
});
assProfileForm?.addEventListener('change', (event) => {
  const field = event.target.closest('[data-ass-profile-field], [data-ass-animation]');
  if (field) updateAssProfileField(field.dataset.assProfileField || field.dataset.assAnimation, assStyleFormValue(field));
});

function syncSubtitleStyleAssControls() {
  // ASS 模式用工程轨道样式替换主、副字幕原有的 CSS 控件。
  const assMode = MaweSettings.EDITOR_SETTINGS.assMode === true;
  if (assInlineTextSettings) assInlineTextSettings.hidden = !assMode;
  if (assInlineTextTitle) assInlineTextTitle.hidden = !assMode;
  assInlineTextToggles.forEach((input) => {
    if (input) input.disabled = !assMode;
  });
  if (subtitleStyleAssModeHint) subtitleStyleAssModeHint.hidden = !assMode;
  if (mainSubtitleCssFields) mainSubtitleCssFields.hidden = assMode;
  if (mainAssStyleFields) mainAssStyleFields.hidden = !assMode;
  if (extensionSubtitleCssFields) extensionSubtitleCssFields.hidden = assMode;
  // 副字幕 ASS 样式只在 ASS 模式 + 双语字幕（多重字幕）启用时才有意义。
  if (extensionAssStyleFields) extensionAssStyleFields.hidden = !assMode || !MaweMultiSubtitleCore.multiSubtitleVisible();
  const overlayAssStyleFields = document.getElementById('overlay-ass-style-fields');
  if (overlayAssStyleFields) overlayAssStyleFields.hidden = !assMode || !projectStyleTrack('overlay');
  const library = AsrEditorUtils.normalizeAssStyleLibrary(getAssStyleLibrary());
  const styles = library.styles || [];
  const canEdit = canEditAssStyleLibrary();
  const syncTrack = (role, select, prefix) => {
    if (!select) return;
    const track = projectStyleTrack(role);
    const resolved = AsrEditorUtils.resolveTrackStyle(MaweBoot.DATA, track, library);
    select.disabled = !canEdit;
    select.replaceChildren();
    if (resolved.style && !resolved.libraryStyle) appendAssStyleOption(select, { id: '', name: `${resolved.style.name}（工程样式）` });
    styles.forEach(style => appendAssStyleOption(select, style));
    select.value = resolved.libraryStyle?.id || '';
    const status = document.getElementById(`${prefix}-ass-style-status`);
    if (status) status.textContent = resolved.status === 'linked' ? MAWE_I18N.t('ui.linked.to.style.library') : resolved.style ? MAWE_I18N.t('ui.project.style.is.independent') : MAWE_I18N.t('ui.no.project.style.assigned');
    const save = /** @type {HTMLButtonElement | null} */ (document.getElementById(`${prefix}-ass-style-save-library`));
    if (save) save.disabled = !canEdit || !resolved.style;
  };
  syncTrack('main', mainAssStyleSelect, 'main');
  syncTrack('secondary', extensionAssStyleSelect, 'extension');
  syncTrack('overlay', document.getElementById('overlay-ass-style-select'), 'overlay');
}

function syncAssModeDependentControls() {
  // ASS 字幕模式接管预览样式后，「预览字幕颜色」不再参与预览，禁用并提示跳转；
  // 「颜色字幕样式」在「字幕颜色」页替代「预览颜色样式」，只在 ASS 模式下显示。
  const assMode = MaweSettings.EDITOR_SETTINGS.assMode === true;
  if (MaweDom.subtitleColorUnderlineInput) MaweDom.subtitleColorUnderlineInput.disabled = assMode;
  if (subtitleColorAssModeHint) subtitleColorAssModeHint.hidden = !assMode;
  if (assColorStyleRow) assColorStyleRow.hidden = !assMode;
  if (assColorSpeakerHint) {
    assColorSpeakerHint.hidden = !assMode || assColorStyleSelect?.value !== 'speaker';
  }
  if (MaweDom.subtitleColorStyleControl) {
    MaweDom.subtitleColorStyleControl.hidden = assMode
      || !(MaweDom.subtitleColorUnderlineInput?.checked ?? true);
  }
  syncSubtitleStyleAssControls();
}

const assSpecialSymbolRule = /** @type {HTMLSelectElement | null} */ (document.getElementById('ass-special-symbol-rule'));
function syncAssSymbolRule() {
  const rule = MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule;
  if (assSpecialSymbolRule) assSpecialSymbolRule.value = rule;
  const options = document.getElementById('ass-inline-text-options');
  if (options) options.hidden = rule === 'none';
  const formatHint = document.getElementById('ass-special-format-hint');
  const menuHint = document.getElementById('ass-special-format-menu-hint');
  if (formatHint) {
    // 双符号在「双符号 / 单双皆可」规则下都能识别，示例固定用双符号，并附上
    // 固定双符号的句级效果（原地震动、淡出淡入、放大出现）；「无」规则下整体关闭。
    formatHint.textContent = rule === 'none' ? MAWE_I18N.t('ui.symbol.rules.are.off.symbols.in.subtitles.keep.their')
      : MAWE_I18N.t('ui.use.emphasis.strike.smaller.larger.shake.fade.in.out');
    if (menuHint) menuHint.hidden = rule === 'none';
  }
  /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-ass-symbol]')).forEach((hint) => {
    const { assSymbol: marker, assSymbolLabel: label } = hint.dataset;
    if (hint.dataset.assSymbolFixed === 'true') {
      hint.textContent = `${marker}${label}${marker}`;
      return;
    }
    const sample = (width) => `${marker.repeat(width)}${label}${marker.repeat(width)}`;
    hint.textContent = rule === 'both' ? `${sample(1)}/${sample(2)}` : sample(2);
  });
}
assSpecialSymbolRule?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ assSpecialSymbolRule: assSpecialSymbolRule.value });
  // 字词块归位的 MASS 成对检测与识别规则保持同源（见 editor-wiring-initial-config）。
  AsrEditorUtils.setMassSymbolRule(assSpecialSymbolRule.value);
  syncAssSymbolRule();
  MawePlaybackLoop.refreshSubtitlePreview();
});
function syncAssModeControl() {
  const enabled = MaweSettings.EDITOR_SETTINGS.assMode === true;
  const quickToggle = document.getElementById('ass-mode-quick-toggle');
  if (quickToggle) {
    quickToggle.classList.toggle('active', enabled);
    quickToggle.setAttribute('aria-pressed', String(enabled));
  }
  const quickOpen = document.getElementById('ass-style-quick-open');
  if (quickOpen) quickOpen.hidden = !enabled;
  MaweAssFrame?.syncAssFrameControls?.();
  // 工具栏「烧录视频」按钮只在 ASS 字幕模式下显示。
  MaweBurnVideoExport?.syncButton?.();
  syncAssSymbolRule();
  syncAssModeDependentControls();
  updateAssStylePreviewModeHints();
  assInlineTextToggles.forEach((input) => {
    const key = input.dataset.assInlineSetting;
    input.checked = key === 'assEmphasisSyntax' ? MaweSettings.EDITOR_SETTINGS[key] !== 'none' : MaweSettings.EDITOR_SETTINGS[key] !== false;
  });
  if (assStyleForm && !assStyleForm.hidden) syncAssStyleForm(selectedAssStyle());
  if (!assModeToggle) return;
  assModeToggle.checked = MaweSettings.EDITOR_SETTINGS.assMode === true;
  assModeToggle.setAttribute('aria-checked', String(assModeToggle.checked));
}

assModeToggle?.addEventListener('change', () => {
  MaweHistory.pushPreviewUndo('切换 ASS 字幕模式', MaweHistory.snapshotPreviewState());
  if (assModeToggle.checked) disableHtmlSubtitleMode();
  MaweSettings.updateEditorSettings({ assMode: assModeToggle.checked });
  syncAssModeControl();
  MawePreviewGeometry.refreshPreviewGeometryEditable();
  MawePlaybackLoop.refreshSubtitlePreview();
  MaweHint.flashHint(assModeToggle.checked ? MAWE_I18N.t('ui.ass.subtitle.preview.enabled') : MAWE_I18N.t('ui.original.subtitle.preview.restored'), 'success');
});

document.getElementById('ass-mode-quick-toggle')?.addEventListener('click', () => assModeToggle?.click());
document.getElementById('ass-style-quick-open')?.addEventListener('click', () => assStyleManagerOpenButton?.click());

assInlineTextToggles.forEach((input) => {
  input.addEventListener('change', () => {
    const key = input.dataset.assInlineSetting;
    const value = key === 'assEmphasisSyntax' ? (input.checked ? 'both' : 'none') : input.checked;
    MaweSettings.updateEditorSettings({ [key]: value });
    syncAssStyleManager();
    MawePlaybackLoop.refreshSubtitlePreview();
  });
});
managerService.usesServerStorage = assStyleLibraryUsesServerStorage;
managerService.setStatus = setAssStyleLibraryStatus;
managerService.sync = syncAssStyleManager;
managerService.initializeProjectStyles = initializeProjectStyles;
MaweAssManagerWiring = Object.freeze({
  initializeProjectStyles,
  projectStyleOptions: role => ({ styles: getAssStyleLibrary().styles, ...AsrEditorUtils.resolveTrackStyle(MaweBoot.DATA, projectStyleTrack(role), getAssStyleLibrary()) }),
  applyProjectStyleSelection,
  openProjectStyleEditor,
  saveProjectStyleToLibrary,
  syncAssModeDependentControls,
  syncAssStyleManager,
  syncAssModeControl,
  updateAssStyleLibraryStatus,
  updateAssStylePreviewModeHints,
});


}
import { disableHtmlSubtitleMode } from './editor-html-subtitles.js';
