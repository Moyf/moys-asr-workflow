// Only explicit card actions create a coach mark. The highlighted control stays live and focused.
let dismissActive;
export function dismissCoachMark() { dismissActive?.(); }

export function showCoachMark({ target, placementAnchor = target, title, message, dismissLabel, delayMs = 0, focusTarget = false }) {
  dismissCoachMark();
  if (!target?.isConnected || !placementAnchor?.isConnected || !message) return;
  target.setAttribute('data-maw-coach-target', '');
  const listeners = new AbortController();
  const listen = (node, type, fn, options = {}) => node?.addEventListener(type, fn, { ...options, signal: listeners.signal });
  const card = document.createElement('aside');
  card.className = 'maw-feature-coach';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', title);
  const content = document.createElement('div');
  const heading = document.createElement('strong');
  heading.textContent = title;
  const description = document.createElement('p');
  description.id = 'maw-feature-coach-description';
  description.textContent = message;
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = dismissLabel;
  content.append(heading, description, done);
  card.append(content);
  let timer, frame, resize, intersection, mutations;
  const dismiss = () => {
    if (dismissActive !== dismiss) return;
    target.removeAttribute('data-maw-coach-target');
    listeners.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    resize?.disconnect();
    intersection?.disconnect();
    mutations?.disconnect();
    if (card.isConnected) {
      const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== description.id);
      if (ids.length) target.setAttribute('aria-describedby', ids.join(' '));
      else target.removeAttribute('aria-describedby');
      card.remove();
    }
    dismissActive = undefined;
  };
  dismissActive = dismiss;
  const outside = event => { if (!card.contains(event.target)) dismiss(); };
  listen(document, 'pointerdown', outside, { capture: true, passive: true });
  listen(document, 'click', outside, { capture: true });
  // Dismiss before the document's tooltip handler sees the newly focused control.
  listen(window, 'focusin', event => {
    if (event.target !== target && !card.contains(event.target)) dismiss();
  }, { capture: true });
  listen(window, 'keydown', event => {
    if (event.key === 'Tab' && card.isConnected && !event.shiftKey && event.target === target) {
      event.preventDefault();
      done.focus({ preventScroll: true });
    } else if (event.key === 'Tab' && event.shiftKey && event.target === done) {
      event.preventDefault();
      target.focus({ preventScroll: true });
    } else if (event.key === 'Escape' && card.isConnected) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (card.contains(document.activeElement)) target.focus({ preventScroll: true });
      dismiss();
    } else if (!card.contains(event.target) && !['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) {
      dismiss(); // Let the same key reach the actual control or shortcut.
    }
  }, { capture: true });
  listen(done, 'click', () => { dismiss(); if (target.isConnected) target.focus({ preventScroll: true }); });
  listen(window, 'pagehide', dismiss);
  listen(document, 'visibilitychange', () => { if (document.hidden) dismiss(); });

  function place() {
    if (!target.isConnected || !placementAnchor.isConnected || !placementAnchor.getClientRects().length || getComputedStyle(target).visibility !== 'visible'
        || target.closest('[hidden], [inert], [aria-hidden="true"]')) return dismiss();
    const rect = placementAnchor.getBoundingClientRect();
    const view = window.visualViewport;
    const x = view?.offsetLeft ?? 0, y = view?.offsetTop ?? 0;
    const w = view?.width ?? innerWidth, h = view?.height ?? innerHeight;
    if (rect.bottom <= y || rect.top >= y + h || rect.right <= x || rect.left >= x + w) return dismiss();
    // DOM rects include CSS zoom; fixed offsets and CSS arrow coordinates use local pixels.
    const scale = card.getBoundingClientRect().width / (card.offsetWidth || 1) || 1;
    const gutter = 8 * scale, gap = 12 * scale;
    card.style.maxWidth = Math.max(0, (w - 2 * gutter) / scale) + 'px';
    const above = rect.top - y - gap - gutter, below = y + h - rect.bottom - gap - gutter;
    const preferred = content.scrollHeight * scale + 2 * scale;
    const topSide = below < preferred && above > below;
    const room = topSide ? above : below;
    if (room < 44 * scale) return dismiss();
    content.style.maxHeight = Math.floor(room / scale) + 'px';
    const box = card.getBoundingClientRect();
    const center = Math.max(x, rect.left) + (Math.min(x + w, rect.right) - Math.max(x, rect.left)) / 2;
    const left = Math.max(x + gutter, Math.min(center - box.width / 2, x + w - gutter - box.width));
    card.style.left = left / scale + 'px';
    card.style.top = (topSide ? rect.top - gap - box.height : rect.bottom + gap) / scale + 'px';
    card.dataset.side = topSide ? 'above' : 'below';
    card.style.setProperty('--coach-arrow-x', (center - left) / scale + 'px');
  }
  const queuePlace = () => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(); });
  };
  const show = () => {
    if (!target.isConnected || document.hidden) return dismiss();
    if (typeof card.showPopover === 'function') card.popover = 'manual';
    (target.closest('dialog[open], [role="dialog"]') || document.body).append(card);
    card.showPopover?.(); // Top layer without a modal backdrop or a focus move.
    place();
    if (!card.isConnected) return;
    const ids = target.getAttribute('aria-describedby');
    target.setAttribute('aria-describedby', [ids, description.id].filter(Boolean).join(' '));
    resize = new ResizeObserver(queuePlace);
    resize.observe(placementAnchor); resize.observe(card);
    // Dismiss if a scrolling container clips the target or its panel closes.
    intersection = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) dismiss(); });
    intersection.observe(placementAnchor);
    mutations = new MutationObserver(queuePlace);
    for (let n = target; n; n = n.parentElement) mutations.observe(n, {
      attributes: true, attributeFilter: ['class', 'style', 'aria-hidden', 'hidden', 'inert'], childList: true,
    });
    listen(document, 'scroll', queuePlace, { capture: true, passive: true });
    listen(window, 'resize', queuePlace);
    listen(window.visualViewport, 'resize', queuePlace);
    listen(window.visualViewport, 'scroll', queuePlace);
    if (focusTarget) target.focus({ preventScroll: true });
  };
  if (focusTarget) show();
  else timer = setTimeout(show, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : delayMs);
}
