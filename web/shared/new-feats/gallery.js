import { features, listFeatures, recommendFeature } from './registry.js';
import { newFeatureStrings } from './copy.js';
import { renderFeatureDemo } from './demos.js';

export function featureBrowserStorage(surface) {
  const key = `maw.new-features.${surface}.v1`;
  return {
    read() {
      const stored = localStorage.getItem(key);
      return stored === null ? { enabled: true, seen: [], recent: '' } : JSON.parse(stored);
    },
    write(patch) {
      const prefs = this.read();
      if (patch.enabled !== undefined) prefs.enabled = patch.enabled;
      if (patch.viewed) {
        prefs.seen = [...new Set([...prefs.seen, patch.viewed])];
        prefs.recent = patch.viewed;
      }
      localStorage.setItem(key, JSON.stringify(prefs));
      return prefs;
    },
  };
}

export function featureControlVisible(node) {
  return Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible'
    && !node.matches(':disabled') && !node.closest('[inert], [hidden], [aria-hidden="true"]'));
}

export function initMawNewFeatures() {
  window.MawNewFeatures = { mount: mountGallery, browserStorage: featureBrowserStorage, visible: featureControlVisible };
}

export function mountGallery({ surface, version, entry, storage, language, readyAndIdle, actions, used, languageEvent }) {
  if (!entry) return;
  const copy = () => newFeatureStrings(language());
  const available = card => actions[card.action]?.available();
  const list = () => listFeatures({ surface, version, available });
  const el = (tag, css, ...children) => {
    const element = document.createElement(tag);
    if (css) element.className = css;
    element.append(...children);
    return element;
  };
  const button = (label, click, css = '') => {
    const btn = el('button', css, label);
    btn.type = 'button';
    btn.addEventListener('click', click);
    return btn;
  };
  const focusTitle = () => dialog.querySelector('h2').focus();
  const dialog = el('dialog', 'maw-feature-dialog');
  dialog.dataset.surface = surface;
  dialog.setAttribute('aria-labelledby', 'maw-feature-title');
  const announcement = el('div', 'maw-feature-announcement');
  announcement.setAttribute('role', 'status');
  document.body.append(dialog, announcement);
  entry.setAttribute('aria-haspopup', 'dialog');

  let preferences = null;
  let current = null;
  let returnFocus = null;
  let issue = '';
  let pendingRead = true;
  let writeTail = Promise.resolve();
  let pendingToggle = null;
  let deferred = false;
  let shown = false;
  let timer = 0;
  let lastActivity = performance.now();
  let announcementTimer;
  const pointers = new Set();
  const activityEvents = ['keydown', 'input', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'dragover', 'drop', 'wheel', 'focusin', 'visibilitychange'];

  const read = Promise.resolve().then(() => storage.read()).then(prefs => {
    if (!prefs || typeof prefs.enabled !== 'boolean' || !Array.isArray(prefs.seen)
        || !prefs.seen.every(id => typeof id === 'string') || typeof prefs.recent !== 'string') throw new Error();
    preferences = prefs;
  }).catch(() => { issue = 'readError'; deferred = true; }).finally(() => {
    pendingRead = false;
    refreshArchiveState();
  });

  function announce(key) {
    announcement.textContent = copy()[key];
    clearTimeout(announcementTimer);
    announcementTimer = setTimeout(() => { announcement.textContent = ''; }, 6000);
  }

  function refreshArchiveState() {
    const toggle = dialog.querySelector('input[type="checkbox"]');
    if (toggle) {
      toggle.checked = pendingToggle?.enabled ?? preferences?.enabled ?? true;
      toggle.disabled = pendingRead || !preferences;
    }
    const optOut = dialog.querySelector('.maw-feature-opt-out');
    if (optOut) optOut.disabled = !preferences;
    const status = dialog.querySelector('.maw-feature-status');
    if (status) status.textContent = issue ? copy()[issue] : '';
    for (const row of dialog.querySelectorAll('[data-feature-row]')) {
      const id = row.dataset.featureRow;
      const badge = row.querySelector('.maw-feature-row-badge');
      badge.textContent = preferences?.recent === id ? copy().latest
        : preferences && !preferences.seen.includes(id) ? copy().unread : '';
    }
  }

  function persist(patch) {
    if (patch.enabled !== undefined) pendingToggle = patch;
    refreshArchiveState();
    const task = writeTail.then(async () => {
      await read;
      if (!preferences) return false;
      try {
        preferences = await storage.write(patch);
        if (issue === 'saveError') issue = '';
        return true;
      } catch {
        deferred = true;
        issue = 'saveError';
        announce(issue);
        return false;
      }
    }).finally(() => {
      if (pendingToggle === patch) pendingToggle = null;
      refreshArchiveState();
    });
    writeTail = task;
    return task;
  }

  function remember() {
    if (current) void persist({ viewed: current.id });
    current = null;
  }

  function close({ focus = true } = {}) {
    remember();
    dialog.close();
    if (focus && featureControlVisible(returnFocus)) returnFocus.focus();
    returnFocus = null;
  }

  function open(card = null) {
    if (!dialog.open) returnFocus = document.activeElement;
    current = card;
    issue = issue === 'unavailable' ? '' : issue;
    render();
    if (!dialog.open) dialog.showModal();
    focusTitle();
  }

  function showArchive() {
    remember();
    open();
  }

  function turn(delta) {
    if (!current) return;
    const cards = list();
    const index = cards.indexOf(current);
    if (index < 0 || !cards[index + delta]) return;
    remember();
    open(cards[index + delta]);
  }

  function useAction() {
    if (!current) return;
    const action = actions[current.action];
    if (!list().includes(current)) {
      issue = 'unavailable';
      refreshArchiveState();
      return;
    }
    if (current.action === 'browse') {
      showArchive();
      return;
    }
    // Resolve before closing, and check again at the real destination. Never click it.
    const target = action.target();
    if (!featureControlVisible(target)) {
      issue = 'unavailable';
      refreshArchiveState();
      return;
    }
    const fallback = returnFocus;
    close({ focus: false });
    action.prepareFocus?.();
    if (featureControlVisible(target)) target.focus();
    else if (featureControlVisible(fallback)) fallback.focus();
  }

  function render({ keepFocus = false } = {}) {
    const labels = copy();
    const card = current;
    const previousFocus = keepFocus ? document.activeElement?.dataset.featureControl : null;
    const title = el('h2', '', card ? labels[card.copy][0] : labels.all);
    title.id = 'maw-feature-title';
    title.tabIndex = -1;
    const closeButton = button('×', () => close(), 'maw-feature-close');
    closeButton.setAttribute('aria-label', labels.close);
    closeButton.dataset.featureControl = 'close';
    const status = el('p', 'maw-feature-status');
    status.setAttribute('role', 'status');
    const main = el('div', 'maw-feature-content');
    const footer = el('footer', 'maw-feature-footer');
    const since = version => el('small', 'maw-feature-since', labels.since + version);
    if (card) {
      const description = el('p', 'maw-feature-description', labels[card.copy][1]);
      description.id = 'maw-feature-description';
      dialog.setAttribute('aria-describedby', description.id);
      main.append(el('div', 'maw-feature-layout',
        el('div', 'maw-feature-story', card.sinceVersion ? since(card.sinceVersion) : '', description),
        renderFeatureDemo(el, labels, card)));
      const cards = list();
      const index = cards.indexOf(card);
      if (cards.length > 1 && index >= 0) {
        const previous = button(labels.previous, () => turn(-1));
        const next = button(labels.next, () => turn(1));
        previous.disabled = index <= 0;
        next.disabled = index >= cards.length - 1;
        const pager = el('div', 'maw-feature-pager', previous, el('span', '', `${index + 1} / ${cards.length}`), next);
        pager.setAttribute('role', 'group');
        pager.setAttribute('aria-label', labels.all);
        footer.append(pager);
      }
      const optOut = button(labels.optOut, async () => {
        deferred = true;
        close();
        const saved = await persist({ enabled: false });
        if (saved) announce(surface === 'editor' ? 'editorOptedOut' : 'launcherOptedOut');
      }, 'maw-feature-opt-out');
      const primary = button(labels[card.copy][2], useAction, 'maw-feature-primary');
      primary.dataset.featureControl = 'primary';
      const all = button(labels.all, showArchive);
      all.dataset.featureControl = 'archive';
      footer.append(el('div', 'maw-feature-actions', primary, all, optOut));
    } else {
      dialog.removeAttribute('aria-describedby');
      const check = el('input');
      check.type = 'checkbox';
      check.dataset.featureControl = 'pref';
      check.addEventListener('change', () => {
        deferred = true;
        void persist({ enabled: check.checked });
      });
      const cards = list();
      const rows = cards.map(item => {
        const row = button('', () => {
          if (list().includes(item)) open(item);
          else { issue = 'unavailable'; render({ keepFocus: true }); }
        }, 'maw-feature-row');
        row.dataset.featureRow = item.id;
        row.dataset.featureControl = item.id;
        row.append(el('span', '', el('strong', '', labels[item.copy][0]), item.sinceVersion ? since(item.sinceVersion) : ''),
          el('small', 'maw-feature-row-badge'), el('span', 'maw-feature-row-arrow', '›'));
        row.lastElementChild.setAttribute('aria-hidden', 'true');
        return el('li', '', row);
      });
      main.append(el('p', 'maw-feature-description', labels.archiveHint),
        el('label', 'maw-feature-preference', check, surface === 'editor' ? labels.editorAuto : labels.launcherAuto),
        cards.length ? el('ul', 'maw-feature-list', ...rows) : el('p', 'maw-feature-empty', labels.empty));
    }
    main.append(status);
    dialog.replaceChildren(el('div', 'maw-feature-frame',
      el('header', 'maw-feature-header',
        el('div', '', el('p', 'maw-feature-kicker', `${labels.title} / ${labels[surface]}`), title), closeButton),
      main, ...(card ? [footer] : [])));
    refreshArchiveState();
    if (keepFocus) {
      const nextFocus = [...dialog.querySelectorAll('[data-feature-control]')]
        .find(node => node.dataset.featureControl === previousFocus);
      if (featureControlVisible(nextFocus)) nextFocus.focus();
      else focusTitle();
    }
  }

  entry.addEventListener('click', () => {
    deferred = true;
    showArchive();
    returnFocus = entry;
  });
  const updateLanguage = () => {
    if (surface === 'launcher') entry.textContent = copy().title;
    if (dialog.open) render({ keepFocus: true });
  };
  if (languageEvent) document.addEventListener(languageEvent, updateLanguage);
  else new MutationObserver(updateLanguage).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  updateLanguage();
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  // Intercept before host-level shortcut handlers (some run on document capture).
  window.addEventListener('keydown', event => {
    if (!dialog.open) return;
    event.stopImmediatePropagation();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      // The host save handler is isolated, so also block the browser's Save Page command.
      event.preventDefault();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (current && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
               && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      turn(event.key === 'ArrowLeft' ? -1 : 1);
    } else if (event.key === 'Tab') {
      const controls = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey ? document.activeElement === first || document.activeElement === dialog.querySelector('h2')
        : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  }, true);

  function noteActivity(event) {
    lastActivity = performance.now();
    if (event.type === 'pointerdown') pointers.add(event.pointerId);
    if (event.type === 'pointerup' || event.type === 'pointercancel') pointers.delete(event.pointerId);
  }
  const resetPointers = () => { pointers.clear(); lastActivity = performance.now(); };
  for (const type of activityEvents) window.addEventListener(type, noteActivity, { capture: true, passive: true });
  window.addEventListener('blur', resetPointers);
  window.addEventListener('focus', resetPointers);
  function checkIdle() {
    if (deferred || shown || !preferences?.enabled
        || !features.some(card => card.surface === surface && card.promoted && !preferences.seen.includes(card.id))) {
      clearInterval(timer);
      for (const type of activityEvents) window.removeEventListener(type, noteActivity, true);
      window.removeEventListener('blur', resetPointers);
      window.removeEventListener('focus', resetPointers);
      return;
    }
    const active = document.activeElement;
    if (dialog.open || document.hidden || !document.hasFocus() || pointers.size || active?.isContentEditable
        || active?.matches('textarea, select, input:not([type="checkbox"]):not([type="radio"])')
        || performance.now() - lastActivity < 1500
        || document.querySelector('.mawe-tooltip[aria-hidden="false"]') || !readyAndIdle()) return;
    const candidate = recommendFeature(list(), preferences, shown, used);
    if (candidate) {
      shown = true;
      open(candidate);
    }
  }
  void read.then(() => {
    timer = window.setInterval(checkIdle, 500);
  });
}
