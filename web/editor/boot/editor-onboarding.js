import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweBoot } from './editor-boot.js';
import { getOnboardingEditor } from './editor-boot.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

const hooks = { current: null };

export function scheduleOnboarding() {
  hooks.current?.scheduleStart();
}

export function beginRealSplit(index) {
  hooks.current?.beginRealSplit(index);
}

export function initMaweOnboarding() {
const helpOnboardingButton = document.getElementById('help-onboarding');
const onboardingLayer = document.getElementById('onboarding-layer');
const onboardingSpotlight = document.getElementById('onboarding-spotlight');
const onboardingCard = document.getElementById('onboarding-card');
const onboardingStepCount = document.getElementById('onboarding-step-count');
const onboardingGlyph = document.getElementById('onboarding-glyph');
const onboardingEyebrow = document.getElementById('onboarding-eyebrow');
const onboardingTitle = document.getElementById('onboarding-title');
const onboardingDescription = document.getElementById('onboarding-description');
const onboardingDescriptionNote = document.getElementById('onboarding-description-note');
const onboardingDemo = document.getElementById('onboarding-demo');
const onboardingStatus = document.getElementById('onboarding-status');
const onboardingFootnote = document.getElementById('onboarding-footnote');
const onboardingSkip = document.getElementById('onboarding-skip');
const onboardingSecondary = document.getElementById('onboarding-secondary');
const onboardingPrimary = /** @type {HTMLButtonElement} */ (document.getElementById('onboarding-primary'));
const onboardingHelp = document.getElementById('onboarding-help');
const ONBOARDING_STORAGE_KEY = 'moy.asr.editor.onboarding.v1';
const ONBOARDING_STEP_COUNT = 3;

function serverOnboardingPersistenceEnabled() {
  return typeof MaweBoot.SERVER_CONFIG !== 'undefined'
    && Boolean(
      MaweBoot.SERVER_CONFIG?.settingsUrl
      && Object.prototype.hasOwnProperty.call(MaweBoot.SERVER_CONFIG, 'onboardingStatus'),
    );
}
  const editor = getOnboardingEditor();
  const {
    data: DATA,
    selectedIdxs,
    container,
    projectMediaModal,
    selectOnly,
    performUndo,
    flashHint,
    scrollCueToCenter,
    setEditorSettingsPanelOpen,
    modKeyLabel,
    splitKeyLabel,
  } = editor;
// === 首次打开快速上手 ===
// 快速上手分成三段：WASD 移动 3 次 → Shift+WASD、C、撤销分阶段练习 → 拆分。
// 前两段直接复用编辑器真实选择/历史逻辑；拆分直接引导用户在实际字幕上完成操作。
const onboardingState = {
  open: false,
  mode: 'tour', // 'tour' | 'empty'
  step: 0,
  phase: 'idle', // idle | navigation | navigation-complete | merge-armed | merge-ready | await-undo | merge-complete | split-demo | split-live | complete
  started: false,
  moves: 0,
  lastCueIdx: -1,
  lastMoveKey: '',
  shiftUsed: false,
  mergeBeforeCount: 0,
  mergeSelectedCount: 0,
  splitBeforeCount: 0,
  splitTargetIdx: -1,
};
let onboardingPositionFrame = 0;
let onboardingAdvanceTimer = 0;
let completedInPage = false;

function readOnboardingStatus() {
  if (serverOnboardingPersistenceEnabled()) {
    const status = MaweBoot.SERVER_CONFIG.onboardingStatus;
    return typeof status === 'string' ? status : '';
  }
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) || '';
  } catch (_) {
    return '';
  }
}

function saveOnboardingStatus(status) {
  if (status === 'skipped' && (completedInPage || readOnboardingStatus() === 'completed')) return;
  completedInPage ||= status === 'completed';
  refreshQuickStartHighlight();
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, status);
  } catch (_) {
    // file:// 隐私模式下可能拒绝 localStorage；本次页面仍可继续引导。
  }
  if (!serverOnboardingPersistenceEnabled()) return;
  // Keep server-mode onboarding state outside origin-scoped browser storage so
  // changing the localhost port does not show the guide again.
  MaweBoot.SERVER_CONFIG.onboardingStatus = status;
  try {
    const url = new URL(MaweBoot.SERVER_CONFIG.settingsUrl, window.location.href);
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ onboardingStatus: status }),
      keepalive: true,
    }).catch(() => {
      // The local state remains usable; a later launch can show the guide
      // again if the server could not persist this request.
    });
  } catch (_) {
    // A malformed or unavailable settings URL must not block the editor.
  }
}

function refreshQuickStartHighlight() {
  const unread = !completedInPage && readOnboardingStatus() !== 'completed';
  helpOnboardingButton?.toggleAttribute('data-unread', unread);
  if (unread) helpOnboardingButton?.setAttribute('aria-description', MAWE_I18N.t('ui.quick.start.not.yet.completed'));
  else helpOnboardingButton?.removeAttribute('aria-description');
}

function onboardingIsOpen() {
  return Boolean(onboardingLayer && !onboardingLayer.hidden && onboardingState.open);
}

function onboardingResetTransient() {
  onboardingState.open = false;
  onboardingState.mode = 'tour';
  onboardingState.step = 0;
  onboardingState.phase = 'idle';
  onboardingState.started = false;
  onboardingState.moves = 0;
  onboardingState.lastCueIdx = -1;
  onboardingState.lastMoveKey = '';
  onboardingState.shiftUsed = false;
  onboardingState.mergeBeforeCount = 0;
  onboardingState.mergeSelectedCount = 0;
  onboardingState.splitBeforeCount = 0;
  onboardingState.splitTargetIdx = -1;
  clearTimeout(onboardingAdvanceTimer);
}

function hideOnboarding() {
  if (!onboardingLayer) return;
  onboardingResetTransient();
  onboardingLayer.hidden = true;
  onboardingLayer.setAttribute('aria-hidden', 'true');
  onboardingSpotlight?.classList.remove('show');
  onboardingCard?.classList.remove('complete');
}

function onboardingGetTarget() {
  if (onboardingState.mode === 'empty') return document.getElementById('open-project');
  const selected = container?.querySelector('.cue.selected');
  if (selected) return selected;
  if (onboardingState.step === 2) return container;
  return container;
}

function positionOnboarding() {
  if (!onboardingIsOpen() || !onboardingSpotlight) return;
  const target = onboardingGetTarget();
  if (!target) {
    onboardingSpotlight.classList.remove('show');
    return;
  }
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    onboardingSpotlight.classList.remove('show');
    return;
  }
  const pad = 4;
  onboardingSpotlight.style.left = `${Math.round(rect.left - pad)}px`;
  onboardingSpotlight.style.top = `${Math.round(rect.top - pad)}px`;
  onboardingSpotlight.style.width = `${Math.round(rect.width + pad * 2)}px`;
  onboardingSpotlight.style.height = `${Math.round(rect.height + pad * 2)}px`;
  onboardingSpotlight.classList.add('show');
}

function requestOnboardingPosition() {
  if (!onboardingIsOpen()) return;
  cancelAnimationFrame(onboardingPositionFrame);
  onboardingPositionFrame = requestAnimationFrame(() => positionOnboarding());
}

function onboardingModKey() {
  return modKeyLabel();
}

function onboardingIsEnglish() {
  return MAWE_I18N?.language === 'en';
}

function onboardingSplitKey() {
  return splitKeyLabel();
}

function onboardingShortcutSplitKey() {
  const label = MaweShortcuts.splitVariantLabel('b');
  return label.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function onboardingText(value) {
  const text = String(value ?? '');
  const translateText = MAWE_I18N?.translateText;
  return typeof translateText === 'function' ? translateText(text) : text;
}

function onboardingSentence(parts) {
  const separator = onboardingIsEnglish() ? ' ' : '';
  return parts.map((part) => onboardingText(part)).join(separator);
}

function onboardingSplitDescription() {
  const key = onboardingSplitKey().replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
  return MAWE_I18N.t('ui.double.click.a.subtitle.in.the.subtitle.list.the')
    .replace('{key}', `<kbd>${key}</kbd>`);
}

function onboardingSettingsTip() {
  return MAWE_I18N.t('ui.while.editing.subtitles.you.can.also.split.directly.with')
    .replace('{settingsButton}', `<button type="button" id="onboarding-split-settings">${MAWE_I18N.t('ui.settings')}</button>`);
}

function onboardingSetStatus(parts) {
  if (!onboardingStatus) return;
  if (Array.isArray(parts)) {
    onboardingStatus.innerHTML = parts.join('');
  } else {
    onboardingStatus.textContent = parts || '';
  }
}

function refreshOnboardingSplitKeyOptions() {
  const options = document.getElementById('onboarding-split-key-options');
  if (options) {
    options.textContent = `Enter / ${onboardingModKey()}+Enter`;
  }
}

function renderOnboardingDemo() {
  if (!onboardingDemo) return;
  if (onboardingState.mode === 'empty') {
    onboardingDemo.innerHTML = `<div class="onboarding-empty-demo">📂 <span>${MAWE_I18N.t('ui.open.a.project.and.this.space.will.guide.you')}</span></div>`;
    return;
  }
  if (onboardingState.step === 0) {
    const activeKey = onboardingState.lastMoveKey || '';
    onboardingDemo.innerHTML = `
      <div class="onboarding-key-grid" aria-label="${MAWE_I18N.t('ui.wasd.key.layout')}">
        <span></span><span class="onboarding-key ${activeKey === 'w' ? 'active' : ''}">W</span><span></span><span></span>
        <span class="onboarding-key ${activeKey === 'a' ? 'active' : ''}">A</span>
        <span class="onboarding-key ${activeKey === 's' ? 'active' : ''}">S</span>
        <span class="onboarding-key ${activeKey === 'd' ? 'active' : ''}">D</span><span></span>
      </div>`;
    return;
  }
  if (onboardingState.step === 1) {
    if (onboardingState.phase === 'merge-complete') {
      onboardingDemo.innerHTML = `<div class="onboarding-undo-demo"><span>${MAWE_I18N.t('ui.undone')}</span><span class="mini-check">✓</span></div>`;
      return;
    }
    const merged = onboardingState.phase === 'await-undo';
    const selectedCount = Math.max(1, Math.min(3, selectedIdxs.size));
    onboardingDemo.innerHTML = merged
      ? `<div class="onboarding-mini-cues"><div class="onboarding-mini-cue merged"><b>01</b><span>${MAWE_I18N.t('ui.adjacent.subtitles.merged')}</span><span class="mini-check">✓</span></div></div>`
      : `<div class="onboarding-mini-cues">
          <div class="onboarding-mini-cue ${selectedCount >= 1 ? 'selected' : ''}"><b>01</b><span>${MAWE_I18N.t('ui.first.subtitle')}</span></div>
          <div class="onboarding-mini-cue ${selectedCount >= 2 ? 'selected' : ''}"><b>02</b><span>${MAWE_I18N.t('ui.second.subtitle')}</span></div>
          <div class="onboarding-mini-cue ${selectedCount >= 3 ? 'selected' : ''}"><b>03</b><span>${MAWE_I18N.t('ui.third.subtitle')}</span></div>
        </div>`;
    return;
  }
  if (onboardingState.phase === 'split-live') {
    onboardingDemo.innerHTML = `<div class="onboarding-undo-demo"><span>${MAWE_I18N.t('ui.highlighted.subtitle')}</span><kbd>${onboardingSplitKey()}</kbd><span>${MAWE_I18N.t('ui.real.split')}</span></div>`;
    return;
  }
  if (onboardingState.phase === 'complete') {
    onboardingDemo.innerHTML = `
      <ul class="onboarding-extra-tips" id="onboarding-extra-tips">
        <li>${MAWE_I18N.t('ui.you.can.also.right.click.a.subtitle.and.choose')}</li>
        <li>${MAWE_I18N.t('ui.when.the.mouse.is.over.the.waveform.right.click').replaceAll('{splitKey}', `<kbd>${onboardingShortcutSplitKey()}</kbd>`)}</li>
        <li>${onboardingSettingsTip()}</li>
      </ul>`;
    return;
  }
  onboardingDemo.innerHTML = `<div class="onboarding-split-demo"><span class="onboarding-split-piece">${MAWE_I18N.t('ui.the.weather.is.nice.today')}</span><span class="onboarding-split-caret" aria-hidden="true"></span><span class="onboarding-split-piece right">${MAWE_I18N.t('ui.let.s.go.for.a.walk')}</span></div>`;
}

function renderOnboarding() {
  if (!onboardingLayer) return;
  onboardingLayer.hidden = !onboardingState.open;
  onboardingLayer.setAttribute('aria-hidden', String(!onboardingState.open));
  if (!onboardingState.open) return;

  onboardingCard?.classList.toggle('complete', onboardingState.phase === 'complete');
  onboardingStepCount.textContent = onboardingState.mode === 'empty'
    ? '' : `${onboardingState.step + 1} / ${ONBOARDING_STEP_COUNT}`;
  onboardingFootnote.hidden = onboardingState.mode === 'empty' || onboardingState.phase === 'complete';
  onboardingSecondary.hidden = true;
  onboardingPrimary.disabled = false;
  onboardingPrimary.hidden = false;
  if (onboardingDescriptionNote) onboardingDescriptionNote.hidden = true;
  refreshOnboardingSplitKeyOptions();

  if (onboardingState.mode === 'empty') {
    onboardingGlyph.textContent = '↗';
    onboardingEyebrow.textContent = MAWE_I18N.t('ui.quick.start');
    onboardingTitle.textContent = MAWE_I18N.t('ui.open.a.project.to.start.the.quick.start.guide');
    onboardingDescription.textContent = MAWE_I18N.t('ui.open.a.project.with.subtitles.first.the.editor.will');
    onboardingSetStatus('');
    onboardingPrimary.textContent = MAWE_I18N.t('ui.open.project');
    onboardingSecondary.textContent = MAWE_I18N.t('ui.try.later');
    onboardingSecondary.hidden = false;
    renderOnboardingDemo();
    requestOnboardingPosition();
    return;
  }

  if (onboardingState.phase === 'complete') {
    onboardingGlyph.textContent = '✓';
    onboardingEyebrow.textContent = MAWE_I18N.t('ui.quick.start.complete');
    onboardingTitle.textContent = MAWE_I18N.t('ui.done');
    onboardingDescription.textContent = onboardingSentence([
      '已掌握基础操作。',
      '可以在右上角的【帮助】中随时查看。',
    ]);
    onboardingSetStatus('');
    onboardingPrimary.textContent = MAWE_I18N.t('ui.open.full.help');
    onboardingSecondary.textContent = MAWE_I18N.t('ui.finish.guide');
    onboardingSecondary.hidden = false;
    renderOnboardingDemo();
    requestOnboardingPosition();
    return;
  }

  if (onboardingState.step === 0) {
    onboardingGlyph.textContent = 'W';
    onboardingEyebrow.textContent = MAWE_I18N.t('ui.edit.like.a.game');
    onboardingTitle.textContent = MAWE_I18N.t('ui.use.wasd.to.move.through.subtitles.just.like.a');
    onboardingDescription.textContent = MAWE_I18N.t('ui.select.any.subtitle.then.move.through.nearby.subtitles.with');
    if (onboardingDescriptionNote) {
      onboardingDescriptionNote.textContent = MAWE_I18N.t('ui.in.the.subtitle.list.use.w.and.s.to');
      onboardingDescriptionNote.hidden = false;
    }
    const navigationComplete = onboardingState.phase === 'navigation-complete';
    onboardingSetStatus(navigationComplete
      ? ['<span>', MAWE_I18N.t('ui.selected'), '</span> <b>', String(onboardingState.moves), '</b> / 3 <span>', MAWE_I18N.t('ui.times'), '</span> · ', MAWE_I18N.t('ui.complete.click.next')]
      : ['<span>', MAWE_I18N.t('ui.selected'), '</span> <b>', String(onboardingState.moves), '</b> / 3 <span>', MAWE_I18N.t('ui.times'), '</span>']);
    onboardingPrimary.hidden = !navigationComplete;
    onboardingPrimary.textContent = MAWE_I18N.t('ui.next');
    onboardingPrimary.disabled = false;
  } else if (onboardingState.step === 1) {
    onboardingGlyph.textContent = 'C';
    onboardingEyebrow.textContent = MAWE_I18N.t('ui.common.operations');
    onboardingPrimary.hidden = true;
    if (onboardingState.phase === 'merge-complete') {
      onboardingTitle.textContent = MAWE_I18N.t('ui.merge.undone');
      onboardingDescription.textContent = MAWE_I18N.t('ui.the.edit.has.been.undone.click.next.to.move');
      onboardingSetStatus(MAWE_I18N.t('ui.complete.click.next'));
      onboardingPrimary.hidden = false;
      onboardingPrimary.textContent = MAWE_I18N.t('ui.next');
    } else if (onboardingState.phase === 'await-undo') {
      const titleSeparator = onboardingIsEnglish() ? ': ' : '：';
      onboardingTitle.textContent = `${onboardingModKey()}+Z${titleSeparator}${MAWE_I18N.t('ui.undo.the.merge.you.just.made')}`;
      onboardingDescription.textContent = onboardingSentence([
        '已合并。现在按', `${onboardingModKey()}+Z`, '撤销刚才的合并。',
      ]);
      onboardingSetStatus([
        '<span>', MAWE_I18N.t('ui.merged'), '</span> <b>', String(onboardingState.mergeSelectedCount), '</b> <span>',
        MAWE_I18N.t('ui.subtitles'), ' · ', MAWE_I18N.t('ui.press'), '</span> <b>', onboardingModKey(), '+Z</b>',
      ]);
      onboardingPrimary.textContent = MAWE_I18N.t('ui.waiting.for.undo');
      onboardingPrimary.disabled = true;
    } else if (onboardingState.phase === 'merge-ready') {
      onboardingTitle.textContent = MAWE_I18N.t('ui.press.c.to.merge.subtitles');
      onboardingDescription.textContent = MAWE_I18N.t('ui.adjacent.subtitles.are.selected.now.press.c.to.merge');
      onboardingSetStatus([
        '<span>', MAWE_I18N.t('ui.selected.2'), '</span> <b>', String(onboardingState.mergeSelectedCount), '</b> <span>',
        MAWE_I18N.t('ui.subtitles'), ' · ', MAWE_I18N.t('ui.press'), '</span> <b>C</b>',
      ]);
    } else {
      onboardingTitle.textContent = MAWE_I18N.t('ui.shift.wasd.extend.the.selection');
      onboardingDescription.textContent = MAWE_I18N.t('ui.hold.shift.and.use.wasd.to.select.at.least');
      onboardingSetStatus([
        '<span>', MAWE_I18N.t('ui.selected.2'), '</span> <b>', String(selectedIdxs.size), '</b> <span>', MAWE_I18N.t('ui.subtitles'), '</span>',
      ]);
    }
  } else {
    onboardingGlyph.textContent = '↪';
    onboardingEyebrow.textContent = MAWE_I18N.t('ui.edit.the.timeline');
    onboardingTitle.textContent = MAWE_I18N.t('ui.finally.split.a.subtitle.at.the.cursor');
    if (onboardingState.phase === 'split-live') {
      onboardingDescription.innerHTML = onboardingSplitDescription();
      onboardingSetStatus(['<span>', MAWE_I18N.t('ui.press'), '</span> <b>', onboardingSplitKey(), '</b> <span>', MAWE_I18N.t('ui.to.complete.the.real.split'), '</span>']);
      onboardingPrimary.hidden = true;
      onboardingPrimary.disabled = true;
      onboardingSecondary.textContent = MAWE_I18N.t('ui.skip.real.split');
      onboardingSecondary.hidden = false;
    } else {
      onboardingDescription.innerHTML = onboardingSplitDescription();
      onboardingSetStatus('');
      onboardingPrimary.hidden = true;
      onboardingSecondary.textContent = MAWE_I18N.t('ui.skip.real.split');
      onboardingSecondary.hidden = false;
    }
  }
  renderOnboardingDemo();
  requestOnboardingPosition();
}

function findOnboardingSplitTarget() {
  for (let i = 0; i < AsrEditorUtils.getMainTrack(DATA).segments.length; i++) {
    const segment = AsrEditorUtils.getMainTrack(DATA).segments[i];
    if (segment && segment.end - segment.start >= 200 && String(segment.text || '').trim().length >= 2) return i;
  }
  return -1;
}

function onboardingFocusCard() {
  onboardingCard?.focus({ preventScroll: true });
}

function openOnboarding({ force = false } = {}) {
  if (!onboardingLayer) return;
  if (!force && readOnboardingStatus()) return;
  if (!AsrEditorUtils.getMainTrack(DATA).segments.length) {
    onboardingResetTransient();
    onboardingState.open = true;
    onboardingState.mode = 'empty';
    renderOnboarding();
    return;
  }
  onboardingResetTransient();
  onboardingState.open = true;
  onboardingState.mode = 'tour';
  onboardingState.step = 0;
  onboardingState.phase = 'navigation';
  startOnboardingNavigation();
}

function maybeStartOnboarding() {
  if (onboardingIsOpen()) {
    if (onboardingState.mode === 'empty' && AsrEditorUtils.getMainTrack(DATA).segments.length) openOnboarding({ force: true });
    return;
  }
  if (readOnboardingStatus()) return;
  if (projectMediaModal?.classList.contains('show')) return;
  openOnboarding();
}

function finishOnboarding(status = 'completed') {
  // 引导中如果停在真实合并之后，跳过时先恢复工程，避免留下半完成的教学改动。
  if (onboardingState.phase === 'await-undo' && AsrEditorUtils.getMainTrack(DATA).segments.length < onboardingState.mergeBeforeCount) {
    performUndo();
  }
  saveOnboardingStatus(status);
  hideOnboarding();
}

function advanceOnboardingStep(nextStep) {
  clearTimeout(onboardingAdvanceTimer);
  onboardingState.step = nextStep;
  if (nextStep === 1) {
    startOnboardingMerge();
    return;
  }
  if (nextStep === 2) {
    prepareOnboardingSplit();
    return;
  }
  onboardingState.phase = nextStep === 0 ? 'idle' : nextStep === 1 ? 'idle' : 'split-demo';
  onboardingState.started = false;
  onboardingState.shiftUsed = false;
  onboardingState.moves = nextStep === 0 ? onboardingState.moves : 0;
  renderOnboarding();
  onboardingFocusCard();
}

function startOnboardingNavigation() {
  onboardingState.started = true;
  onboardingState.phase = 'navigation';
  onboardingState.moves = 0;
  const startIdx = editor.currentCuePanelIdx >= 0 ? editor.currentCuePanelIdx : 0;
  selectOnly(Math.min(startIdx, AsrEditorUtils.getMainTrack(DATA).segments.length - 1));
  onboardingState.lastCueIdx = editor.currentCuePanelIdx;
  renderOnboarding();
  onboardingFocusCard();
}

function startOnboardingMerge() {
  onboardingState.started = true;
  onboardingState.phase = 'merge-armed';
  onboardingState.shiftUsed = false;
  onboardingState.mergeBeforeCount = AsrEditorUtils.getMainTrack(DATA).segments.length;
  onboardingState.mergeSelectedCount = 0;
  if (selectedIdxs.size !== 1) selectOnly(editor.currentCuePanelIdx >= 0 ? editor.currentCuePanelIdx : 0);
  renderOnboarding();
  onboardingFocusCard();
}

function prepareOnboardingSplit() {
  const targetIdx = findOnboardingSplitTarget();
  if (targetIdx < 0) {
    flashHint(MAWE_I18N.t('ui.this.project.does.not.have.a.subtitle.long.enough'), 'invalid');
    finishOnboarding('skipped');
    return;
  }
  onboardingState.phase = 'split-demo';
  onboardingState.started = true;
  onboardingState.splitBeforeCount = AsrEditorUtils.getMainTrack(DATA).segments.length;
  onboardingState.splitTargetIdx = targetIdx;
  selectOnly(targetIdx);
  const target = container.querySelector(`.cue[data-idx="${targetIdx}"]`);
  if (target) {
    scrollCueToCenter(target);
    // 教学中的真实拆分需要一个可直接双击的字幕；原有舒适区逻辑可能认为
    // 目标已在列表内，却刚好落在 sticky 工具栏后面，这里用一次即时居中兜底。
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
  }
  renderOnboarding();
  onboardingFocusCard();
}

function beginOnboardingRealSplit(idx) {
  if (onboardingState.step !== 2 || onboardingState.phase !== 'split-demo'
      || idx !== onboardingState.splitTargetIdx) return;
  onboardingState.phase = 'split-live';
  onboardingState.started = true;
  renderOnboarding();
  onboardingFocusCard();
}

function onboardingObserveRender() {
  if (!onboardingIsOpen() || onboardingState.mode !== 'tour') return;
  if (onboardingState.step === 1 && (onboardingState.phase === 'merge-armed' || onboardingState.phase === 'merge-ready')
      && AsrEditorUtils.getMainTrack(DATA).segments.length < onboardingState.mergeBeforeCount) {
    onboardingState.phase = 'await-undo';
    onboardingState.started = true;
    onboardingState.mergeSelectedCount = Math.max(2, onboardingState.mergeSelectedCount || 2);
    renderOnboarding();
    flashHint(onboardingIsEnglish()
      ? `Merged ${onboardingState.mergeSelectedCount} subtitles; now press ${onboardingModKey()}+Z to undo.`
      : `已合并 ${onboardingState.mergeSelectedCount} 条；现在按 ${onboardingModKey()}+Z 撤销`, 'success');
    return;
  }
  if (onboardingState.step === 1 && onboardingState.phase === 'await-undo'
      && AsrEditorUtils.getMainTrack(DATA).segments.length === onboardingState.mergeBeforeCount) {
    flashHint(MAWE_I18N.t('ui.the.practice.edit.was.undone.click.next.to.learn'), 'success');
    onboardingState.phase = 'merge-complete';
    onboardingState.started = false;
    renderOnboarding();
    onboardingFocusCard();
    return;
  }
  if (onboardingState.step === 2 && (onboardingState.phase === 'split-demo' || onboardingState.phase === 'split-live')
      && AsrEditorUtils.getMainTrack(DATA).segments.length > onboardingState.splitBeforeCount) {
    onboardingState.phase = 'complete';
    onboardingState.started = false;
    saveOnboardingStatus('completed');
    renderOnboarding();
    flashHint(MAWE_I18N.t('ui.split.complete.use.undo.if.you.need.to.roll'), 'success');
  }
}

function closeOnboardingAndOpenHelp() {
  finishOnboarding(onboardingState.phase === 'complete' ? 'completed' : 'skipped');
  editor.openHelp();
}

onboardingPrimary?.addEventListener('click', () => {
  if (onboardingState.mode === 'empty') {
    hideOnboarding();
    document.getElementById('open-project')?.click();
    return;
  }
  if (onboardingState.phase === 'complete') {
    closeOnboardingAndOpenHelp();
    return;
  }
  if (onboardingState.step === 0 && onboardingState.phase === 'navigation-complete') advanceOnboardingStep(1);
  else if (onboardingState.step === 1 && onboardingState.phase === 'merge-complete') advanceOnboardingStep(2);
});

onboardingSecondary?.addEventListener('click', () => {
  if (onboardingState.mode === 'empty') {
    finishOnboarding('skipped');
    return;
  }
  if (onboardingState.step === 2 && ['split-demo', 'split-live'].includes(onboardingState.phase)) {
    finishOnboarding('skipped');
  } else if (onboardingState.phase === 'complete') {
    finishOnboarding('completed');
  }
});

onboardingSkip?.addEventListener('click', () => finishOnboarding('skipped'));
onboardingHelp?.addEventListener('click', () => closeOnboardingAndOpenHelp());
onboardingDemo?.addEventListener('click', (event) => {
  const target = event.target instanceof Element
    ? event.target.closest('#onboarding-split-settings')
    : null;
  if (!target) return;
  setEditorSettingsPanelOpen(true);
  /** @type {HTMLElement} */ (target).blur();
});
helpOnboardingButton?.addEventListener('click', () => {
  editor.closeHelp();
  openOnboarding({ force: true });
});
document.addEventListener('mawe:languagechange', () => {
  refreshQuickStartHighlight();
  if (onboardingIsOpen()) renderOnboarding();
});
document.getElementById('help-panel')?.addEventListener('mawe:help-open', refreshQuickStartHighlight);
window.addEventListener('resize', requestOnboardingPosition);
window.addEventListener('scroll', requestOnboardingPosition, true);

function scheduleOnboardingAfterRender() {
  requestAnimationFrame(() => {
    maybeStartOnboarding();
    onboardingObserveRender();
    requestOnboardingPosition();
  });
}
// 快速上手在打开时就接管自己的练习阶段；普通首次打开不会影响现有快捷键。
// 这个监听器放在 WASD / C 的真实快捷键之后，确保读取到已经更新的选区。
document.addEventListener('keydown', (event) => {
  if (!onboardingIsOpen()) return;
  if (MaweShortcuts.wasModalOpen(event)) return;
  event = MaweShortcuts.resolveEvent(event);
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    finishOnboarding('skipped');
    return;
  }
  if (onboardingState.mode !== 'tour' || !onboardingState.started) return;
  const key = event.key.toLowerCase();
  const wasd = key === 'w' || key === 'a' || key === 's' || key === 'd';
  if (onboardingState.step === 0 && onboardingState.phase === 'navigation'
      && wasd && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.repeat) {
    const nextIdx = editor.currentCuePanelIdx;
    if (nextIdx >= 0 && nextIdx !== onboardingState.lastCueIdx) {
      onboardingState.lastCueIdx = nextIdx;
      onboardingState.moves += 1;
      onboardingState.lastMoveKey = key;
      renderOnboarding();
      if (onboardingState.moves >= 3) {
        onboardingAdvanceTimer = setTimeout(() => {
          if (!onboardingIsOpen() || onboardingState.step !== 0 || onboardingState.moves < 3) return;
          onboardingState.phase = 'navigation-complete';
          onboardingState.started = false;
          renderOnboarding();
          onboardingFocusCard();
        }, 420);
      }
    }
    return;
  }
  if (onboardingState.step === 1 && onboardingState.phase === 'merge-armed'
      && wasd && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.repeat) {
    if (selectedIdxs.size > 1) {
      onboardingState.shiftUsed = true;
      onboardingState.mergeSelectedCount = selectedIdxs.size;
      onboardingState.phase = 'merge-ready';
      renderOnboarding();
    }
  }
});

  hooks.current = Object.freeze({
    afterRender: scheduleOnboardingAfterRender,
    scheduleStart: scheduleOnboardingAfterRender,
    beginRealSplit: beginOnboardingRealSplit,
  });
  scheduleOnboardingAfterRender();
  refreshQuickStartHighlight();
}
