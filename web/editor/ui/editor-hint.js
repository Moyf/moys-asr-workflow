// 提示卡系统（flashHint / dismissHintCard）与波形缩放限位提示状态。
// 由 split-cluster codemod 自 editor.js 拆出。
import { MaweHost } from '../boot/editor-host.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { createUtilsModule as createConsoleMirrorModule } from '../../shared/utils/console-mirror.js';
export let MaweHint;

export function initMaweHint() {
  'use strict';

  // 装配器无参调用；宿主对象固定为当前页面 window。
  const global = window;

  // 报错类提示同时镜像到 DevTools 控制台：提示卡消失后，控制台
  // 副本（含调用方透传的原始 error）供事后回查失败原因。
  const consoleMirror = createConsoleMirrorModule({ prefix: '[MAWE][hint]' });



  // === Hint ===
  // 普通提示独立计时，收起时最多叠放三条；常驻和富提示使用独立卡片。
  const HINT_MAX_VISIBLE = 3;
  const HINT_DURATION_MS = 4000;
  const HINT_FADE_OUT_MS = 200;
  const hintTimers = new WeakMap();
  const hintUndoActions = new WeakMap();
  const hintStacks = new WeakMap();
  const transientStates = new WeakMap();
  const shifts = new WeakMap();
  function capturePositions(lane) {
    if (!lane || !lane.children.length || !window.matchMedia ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
    const positions = liveHints(lane).map(card => [card, card.getBoundingClientRect().top]);
    return () => {
      for (const [card, top] of positions) {
        if (!card.isConnected || !card.animate || card.dataset.dismissed) continue;
        shifts.get(card)?.cancel();
        const distance = top - card.getBoundingClientRect().top;
        if (Math.abs(distance) < 1) continue;
        shifts.set(card, card.animate([
          { transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' },
        ], { duration: 160, easing: 'ease-out' }));
      }
    };
  }
  const stackIds = ['hint-stack', 'hint-stack-bottom-right'];

  function applyHintPosition(position) {
    const value = ['top-center', 'top-right', 'bottom-right'].includes(position) ? position : 'top-center';
    document.documentElement.dataset.toastPosition = value;
    return value;
  }

  function dismissHintCard(card, { animate = true } = {}) {
    if (!card || (animate && card.dataset.dismissed)) return;
    const timer = hintTimers.get(card);
    if (timer?.id !== undefined) clearTimeout(timer.id);
    hintTimers.delete(card);
    hintUndoActions.get(card)?.release();
    hintUndoActions.delete(card);
    const lane = transientStates.has(card.parentElement) ? card.parentElement : null;
    card.dataset.dismissed = '1';
    // Covered cards can fade in place; a departing front card must free its slot.
    if (!animate || (lane && !card.inert && liveHints(lane).length)) {
      card.remove();
    } else {
      card.classList.add('hide');
      setTimeout(() => card.remove(), HINT_FADE_OUT_MS);
    }
    if (lane) refreshTransientLane(lane);
  }

  function syncHintTimer(card, paused) {
    const timer = hintTimers.get(card);
    if (!timer) return;
    if (paused) {
      if (timer.id !== undefined) {
        clearTimeout(timer.id);
        timer.id = undefined;
        timer.remaining = Math.max(0, timer.remaining - (performance.now() - timer.started));
      }
      card.dataset.paused = '1';
    } else if (timer.id === undefined) {
      delete card.dataset.paused;
      timer.started = performance.now();
      timer.id = setTimeout(() => dismissHintCard(card), timer.remaining);
    }
  }

  function liveHints(lane) {
    return Array.from(lane.children).filter(card => !card.dataset.dismissed);
  }

  function refreshTransientLane(lane) {
    const cards = liveHints(lane);
    const { hovering, focused } = transientStates.get(lane);
    const reading = hovering || focused;
    lane.dataset.expanded = String(reading);
    lane.tabIndex = cards.length ? 0 : -1;
    cards.forEach((card, index) => {
      const depth = cards.length - index - 1;
      card.dataset.depth = String(depth);
      card.inert = !reading && depth > 0;
      syncHintTimer(card, reading || document.hidden);
    });
  }

  function getTransientLane(stack) {
    const saved = hintStacks.get(stack);
    if (saved) return saved;
    const lane = document.createElement('div');
    lane.className = 'hint-transient';
    lane.setAttribute('aria-label', MAWE_I18N.t('ui.temporary.notifications'));
    lane.setAttribute('role', 'region');
    const state = { hovering: false, focused: false };
    transientStates.set(lane, state);
    hintStacks.set(stack, lane);
    stack.appendChild(lane);

    function update() {
      const animate = capturePositions(lane);
      refreshTransientLane(lane);
      animate();
    }
    lane.addEventListener('mouseenter', () => { state.hovering = true; update(); });
    lane.addEventListener('mouseleave', () => { state.hovering = false; update(); });
    lane.addEventListener('focusin', () => { state.focused = true; update(); });
    lane.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && lane.contains(event.relatedTarget)) return;
      state.focused = false;
      update();
    });
    return lane;
  }

  document.addEventListener('visibilitychange', () => {
    for (const id of stackIds) {
      const lane = hintStacks.get(document.getElementById(id));
      if (lane) refreshTransientLane(lane);
    }
  });


  const inlineWarningMessages = new WeakMap();
  const inlineWarningSelector = [
    '[role="alert"]', '.warning', '.ass-frame-warnings',
    '#multi-subtitle-split-error', '#timed-text-edit-single-hint:not([hidden])',
  ].join(', ');

  function revealInlineWarning(element, message = element?.textContent) {
    if (!element) return;
    const value = String(message || '').trim();
    if (!value) {
      inlineWarningMessages.delete(element);
      return;
    }
    if (!element.isConnected || element.hidden || !element.getClientRects().length) return;
    if (inlineWarningMessages.get(element) === value) return;
    const rect = element.getBoundingClientRect();
    let visibleTop = Math.max(0, rect.top);
    let visibleBottom = Math.min(global.innerHeight || 0, rect.bottom);
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = global.getComputedStyle(parent);
      if (!/(auto|scroll|hidden|clip)/.test(style.overflowY)) continue;
      const clip = parent.getBoundingClientRect();
      visibleTop = Math.max(visibleTop, clip.top);
      visibleBottom = Math.min(visibleBottom, clip.bottom);
    }
    if (visibleTop <= rect.top + 1 && visibleBottom >= rect.bottom - 1) {
      inlineWarningMessages.set(element, value);
      return;
    }
    inlineWarningMessages.set(element, value);
    const reducedMotion = global.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
  }

  function installInlineWarningVisibility() {
    if (!document.body || typeof global.MutationObserver !== 'function') return;
    const elementFor = (node) => node?.nodeType === 1 ? node : node?.parentElement;
    const collectClosest = (root, candidates) => {
      const warning = root?.closest?.(inlineWarningSelector);
      if (warning) candidates.add(warning);
    };
    const collectSubtree = (root, candidates) => {
      collectClosest(root, candidates);
      root?.querySelectorAll?.(inlineWarningSelector).forEach((element) => candidates.add(element));
    };
    const observer = new global.MutationObserver((records) => {
      const targets = new Set();
      const subtrees = new Set();
      const candidates = new Set();
      records.forEach((record) => {
        const target = elementFor(record.target);
        if (target) targets.add(target);
        // Insertion changes the target warning's text, but does not require a
        // traversal of its completed parent list for every appended row.
        if (record.type === 'attributes' && target) subtrees.add(target);
        record.addedNodes?.forEach((node) => {
          const root = elementFor(node);
          if (root) subtrees.add(root);
        });
      });
      targets.forEach((root) => collectClosest(root, candidates));
      subtrees.forEach((root) => {
        // A newly inserted/changed ancestor already covers nested records.
        for (let parent = root.parentElement; parent; parent = parent.parentElement) {
          if (subtrees.has(parent)) return;
        }
        collectSubtree(root, candidates);
      });
      candidates.forEach((element) => revealInlineWarning(element));
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'role'],
    });
    const initial = new Set();
    collectSubtree(document.body, initial);
    initial.forEach((element) => revealInlineWarning(element));
  }

  installInlineWarningVisibility();



  function flashHint(msg, type = 'default', options = {}) {
    const stackId = stackIds[options.position === 'bottom-right' ? 1 : 0];
    let stack = document.getElementById(stackId);
    if (!stack) {
      stack = document.createElement('div'); stack.id = stackId;
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    const card = document.createElement('div');
    // type → 语义类：default 中性 / success 成功 / info 信息 / invalid 不可用提醒 / warning 失败。
    // 仅在有效类型时追加类名，default 维持原 .hint-card 中性外观。
    const typeClass = type === 'success' ? 'hint-success'
      : type === 'info' ? 'hint-info'
      : type === 'invalid' ? 'hint-invalid'
      : type === 'warning' ? 'hint-warning' : '';
    card.className = typeClass ? `hint-card ${typeClass}` : 'hint-card';
    if (options.passive) card.classList.add('hint-passive');
    const undoAction = typeof options.contentBuilder !== 'function' ? options.undoAction : null;
    if (typeof options.contentBuilder === 'function') options.contentBuilder(card);
    else if (undoAction || options.detail) {
      if (undoAction) card.classList.add('hint-with-undo');
      const message = document.createElement('span');
      message.className = 'hint-message';
      message.textContent = msg;
      if (options.detail) {
        const detail = document.createElement('span');
        detail.className = 'hint-detail';
        detail.setAttribute('data-ai-preview-content', '');
        detail.textContent = options.detail;
        message.append(detail);
      }
      card.append(message);
    } else card.textContent = msg;
    if (undoAction) {
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'hint-undo';
      undo.textContent = MAWE_I18N.t('ui.undo.2');
      undoAction.subscribe(() => { undo.disabled = true; });
      hintUndoActions.set(card, undoAction);
      undo.addEventListener('click', () => {
        if (!card.isConnected || card.dataset.dismissed || card.inert || undo.disabled) return;
        if (undoAction.execute()) dismissHintCard(card);
      });
      if (options.undoLabel) undo.title = options.undoLabel;
      card.append(undo);
    }
    const durationMs = Number.isFinite(options.durationMs) ? options.durationMs : HINT_DURATION_MS;
    if (durationMs <= 0) card.dataset.persistent = '1';
    if (options.dismissible || undoAction) {
      if (!undoAction) card.classList.add('hint-dismissible');
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'hint-close';
      close.textContent = '×';
      close.setAttribute('aria-label', MAWE_I18N.t('ui.close'));
      close.addEventListener('click', () => dismissHintCard(card));
      card.appendChild(close);
    }
    // 镜像放在卡片内容就绪之后：contentBuilder 路径 msg 可能为空，
    // 回退用卡片文本兜底，保证保存失败这类富卡片报错不漏镜像。
    consoleMirror.mirrorFeedback(String(msg || card.textContent || ''), type, options);
    const lane = durationMs > 0 && !options.dismissible && !options.contentBuilder ? getTransientLane(stack) : null;
    const animate = capturePositions(lane);
    if (lane) {
      for (const child of Array.from(lane.children)) {
        if (child.dataset.dismissed && !child.inert) child.remove();
      }
      const cards = liveHints(lane);
      if (cards.length >= HINT_MAX_VISIBLE) {
        const oldest = cards.find(item => !item.matches('.hint-with-undo:is(:hover, :focus-within)'));
        dismissHintCard(oldest, { animate: false });
      }
    }
    (lane || stack).appendChild(card);
    if (durationMs > 0) {
      hintTimers.set(card, { remaining: durationMs });
      if (lane) {
        refreshTransientLane(lane);
        animate();
        return card;
      }
      let hovering = false;
      let focused = false;
      const update = () => syncHintTimer(card, hovering || focused);
      card.addEventListener('mouseenter', () => { hovering = true; update(); });
      card.addEventListener('mouseleave', () => { hovering = false; update(); });
      card.addEventListener('focusin', () => { focused = true; update(); });
      card.addEventListener('focusout', event => {
        if (event.relatedTarget && card.contains(/** @type {Node} */ (event.relatedTarget))) return;
        focused = false; update();
      });
      update();
    }
    return card;
  }



  // 振幅到达上下限时由波形模块派发的事件：rAF 节流后仍可能每帧触发，冷却避免提示闪烁
  let lastScaleLimitMsg = '';


  let lastScaleLimitAt = 0;

  let mediaSuccessCard = null;

  function clearMediaSuccessHint() {
    dismissHintCard(mediaSuccessCard, { animate: false });
    mediaSuccessCard = null;
  }

  function flashMediaSuccessHint(message) {
    clearMediaSuccessHint();
    mediaSuccessCard = flashHint(message, 'success');
  }

  const contextHintsShown = new Set();
  function flashContextHintOnce(id, message) {
    if (contextHintsShown.has(id)) return;
    contextHintsShown.add(id);
    try {
      const key = `maw.editor.context-hint.${id}.v1`;
      if (MaweHost.storage.getItem(key) === '1') return;
      MaweHost.storage.setItem(key, '1');
    } catch (_) {
      // Keep the once-per-page guard if this browser does not permit storage.
    }
    flashHint(MAWE_I18N?.translateText?.(message) || message, 'info', { dismissible: true });
  }

  MaweHint = Object.freeze({
    flashContextHintOnce,
    HINT_MAX_VISIBLE,
    HINT_DURATION_MS,
    HINT_FADE_OUT_MS,
    dismissHintCard,
    applyHintPosition,
    flashHint,
    flashMediaSuccessHint,
    clearMediaSuccessHint,
    revealInlineWarning,
    get lastScaleLimitMsg() { return lastScaleLimitMsg; },
    set lastScaleLimitMsg(v) { lastScaleLimitMsg = v; },
    get lastScaleLimitAt() { return lastScaleLimitAt; },
    set lastScaleLimitAt(v) { lastScaleLimitAt = v; }
  });

}
