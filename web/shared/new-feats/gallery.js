import { features, featureReleaseSeries, latestFeatures, listFeatures, recommendFeature, releaseSeries, sameReleaseSeries } from './registry.js';
import { newFeatureStrings } from './copy.js';
import { renderFeatureDemo } from './demos.js';
import { dismissCoachMark, showCoachMark } from './coach-mark.js';

const ARCHIVE_PAGE_SIZE = 6;
const DETAIL_DOT_LIMIT = 6;
const SERIES_FILTER = 'series:';

export function featureBrowserStorage(surface) {
  const key = `maw.new-features.${surface}.v1`;
  return {
    read() {
      const stored = localStorage.getItem(key);
      return stored === null ? { enabled: true, seen: [], recent: '' } : JSON.parse(stored);
    },
    write(patch) {
      const update = () => {
        const prefs = this.read();
        if (patch.resetHistory === true) {
          prefs.seen = [];
          prefs.recent = '';
          delete prefs.reviewed;
        }
        if (patch.enabled !== undefined) prefs.enabled = patch.enabled;
        if (patch.viewed) {
          prefs.seen = [...new Set([...prefs.seen, patch.viewed])];
          prefs.recent = patch.viewed;
        }
        if (patch.reviewed) prefs.reviewed = [...new Set([...(prefs.reviewed ?? []), patch.reviewed])];
        localStorage.setItem(key, JSON.stringify(prefs));
        return prefs;
      };
      return navigator.locks ? navigator.locks.request(key, update) : update();
    },
  };
}

export function featureControlVisible(node) {
  return Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible'
    && !node.matches(':disabled') && !node.closest('[inert], [hidden], [aria-hidden="true"]'));
}

export function initMawNewFeatures() {
  window.MawNewFeatures = { mount: mountGallery, browserStorage: featureBrowserStorage, visible: featureControlVisible, showCoachMark, dismissCoachMark };
}

export function mountGallery({ surface, version, runtimeVersion, entry, shortcut, fallbackFocus, onFirstClose, storage, language, readyAndIdle, actions, used, languageEvent, mascotUrl, keyLabel = key => key }) {
  if (!entry) return;
  const isEditor = surface === 'editor';
  let contentObserver;
  const copy = () => newFeatureStrings(language());
  const available = card => !card.action || actions[card.action]?.available();
  const list = () => listFeatures({ surface, version, available });
  const isUnread = id => !(isEditor ? preferences?.reviewed : preferences?.seen)?.includes(id);
  // With six dots, keep two earlier and three later positions when possible.
  const dotWindowStart = index => Math.max(0, Math.min(index - 2, playback.length - DETAIL_DOT_LIMIT));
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
  const descriptionPart = part => {
    if (typeof part === 'string') return part;
    if (part.br) return el('br');
    if (part.kbd) {
      const label = keyLabel(part.kbd);
      return label ? el('kbd', '', label) : el('span', 'maw-feature-unassigned', copy().unassigned);
    }
    return el('strong', '', part.strong);
  };
  const descriptionBlock = block => {
    if (Array.isArray(block)) return el('p', '', ...block.map(descriptionPart));
    if (block.quote) return el('blockquote', 'maw-feature-quote', ...block.quote.map(descriptionBlock));
    const list = el(block.ordered ? 'ol' : 'ul', '', ...block.list.map(
      item => el('li', '', ...item.map(descriptionPart)),
    ));
    if (block.ordered && block.start !== 1) list.start = block.start;
    return list;
  };
  const chevron = delta => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', delta < 0 ? 'M10 4 6 8 10 12' : 'M6 4 10 8 6 12');
    svg.append(path);
    return svg;
  };
  const focusTitle = () => dialog.querySelector('h2').focus();
  const dialog = el('dialog', 'maw-feature-dialog');
  dialog.dataset.surface = surface;
  dialog.setAttribute('aria-labelledby', 'maw-feature-title');
  const mascot = mascotUrl ? el('img', 'maw-feature-mascot') : null;
  if (mascot) {
    mascot.alt = '';
    mascot.src = mascotUrl;
  }
  const announcement = el('div', 'maw-feature-announcement');
  announcement.setAttribute('role', 'status');
  document.body.append(dialog, announcement);
  entry.setAttribute('aria-haspopup', 'dialog');
  shortcut?.setAttribute('aria-haspopup', 'dialog');

  let preferences = null;
  let current = null;
  let playback = [];
  let archivePage = null;
  let pageSize = ARCHIVE_PAGE_SIZE;
  let firstClosePending = false;
  let archiveFilter = 'all';
  let returnFocus = null;
  let issue = '';
  let pendingRead = true;
  let writeTail = Promise.resolve();
  let pendingToggle = null;
  let restarting = false;
  let deferred = false;
  let shown = false;
  let backdropPress = null;
  let backdropRelease = null;
  const startup = window.MawFeatureStartup;
  let timer = 0;
  let announcementTimer;

  const read = Promise.resolve().then(() => storage.read()).then(prefs => {
    if (!prefs || typeof prefs.enabled !== 'boolean' || !Array.isArray(prefs.seen)
        || !prefs.seen.every(id => typeof id === 'string') || typeof prefs.recent !== 'string'
        || (prefs.reviewed !== undefined && (!Array.isArray(prefs.reviewed)
          || !prefs.reviewed.every(id => typeof id === 'string')))) throw new Error();
    preferences = prefs;
    firstClosePending = isEditor && !prefs.seen.length && !prefs.reviewed?.length;
  }).catch(() => { issue = 'readError'; deferred = true; }).finally(() => {
    pendingRead = false;
    refreshDialogState();
    checkStartupWindow();
  });

  function announce(key) {
    announcement.textContent = copy()[key];
    clearTimeout(announcementTimer);
    announcementTimer = setTimeout(() => { announcement.textContent = ''; }, 6000);
  }

  function archiveCards(cards = list()) {
    if (archiveFilter === 'current') return cards.filter(card => sameReleaseSeries(card.sinceVersion, runtimeVersion));
    if (archiveFilter.startsWith(SERIES_FILTER)) {
      const series = archiveFilter.slice(SERIES_FILTER.length);
      return cards.filter(card => releaseSeries(card.sinceVersion) === series);
    }
    if (archiveFilter === 'read' || archiveFilter === 'unread') {
      return cards.filter(card => isUnread(card.id) === (archiveFilter === 'unread'));
    }
    return cards;
  }

  function refreshDialogState() {
    if (isEditor) {
      const unread = list().some(card => isUnread(card.id));
      entry.toggleAttribute('data-unread', unread);
      if (unread) entry.setAttribute('aria-description', copy().unread);
      else entry.removeAttribute('aria-description');
      if (shortcut) {
        const hideShortcut = !unread || !preferences || !(pendingToggle?.enabled ?? preferences.enabled);
        const restoreFocus = hideShortcut && document.activeElement === shortcut;
        shortcut.hidden = hideShortcut;
        if (restoreFocus) fallbackFocus?.focus();
      }
    }
    const toggle = dialog.querySelector('.maw-feature-preference input');
    if (toggle) {
      toggle.checked = pendingToggle?.enabled ?? preferences?.enabled ?? true;
      toggle.disabled = pendingRead || !preferences || restarting;
    }
    const restart = dialog.querySelector('.maw-feature-restart');
    if (restart) restart.disabled = !preferences || restarting;
    if (restart) {
      dialog.querySelector('.maw-feature-content').inert = restarting;
      dialog.querySelector('.maw-feature-filter').inert = restarting;
      const pager = dialog.querySelector('.maw-feature-archive-pager');
      if (pager) pager.inert = restarting;
    }
    const status = dialog.querySelector('.maw-feature-status');
    if (status) status.textContent = issue ? copy()[issue] : '';
    for (const row of dialog.querySelectorAll('[data-feature-row]')) {
      const id = row.dataset.featureRow;
      const badge = row.querySelector('.maw-feature-row-badge');
      if (!preferences) continue;
      const statusKey = isUnread(id) ? 'unread' : preferences.recent === id ? 'latest' : '';
      badge.dataset.featureStatus = statusKey;
      badge.textContent = statusKey ? copy()[statusKey] : '';
    }
  }

  function persist(patch, failure = 'saveError') {
    if (patch.enabled !== undefined) pendingToggle = patch;
    refreshDialogState();
    const task = writeTail.then(async () => {
      await read;
      if (!preferences) return false;
      try {
        const wasUnread = patch.viewed && isUnread(patch.viewed);
        preferences = await storage.write(patch);
        if (issue === 'saveError' || issue === 'restartError') issue = '';
        if (patch.viewed && wasUnread !== isUnread(patch.viewed)
            && dialog.open && !current && ['read', 'unread'].includes(archiveFilter)) {
          render({ keepFocus: true });
        }
        return true;
      } catch {
        deferred = true;
        issue = failure;
        announce(issue);
        return false;
      }
    }).finally(() => {
      if (pendingToggle === patch) pendingToggle = null;
      refreshDialogState();
    });
    writeTail = task;
    return task;
  }

  async function restartViewing() {
    if (!preferences || restarting) return;
    restarting = true;
    deferred = true;
    const saved = await persist({ resetHistory: true }, 'restartError');
    restarting = false;
    refreshDialogState();
    if (!dialog.open) return;
    if (!saved) {
      dialog.querySelector('.maw-feature-restart')?.focus();
      return;
    }
    archivePage = null;
    archiveFilter = 'all';
    const cards = list();
    if (cards.length) startPlayback(cards);
    else {
      issue = 'restartEmpty';
      render();
      focusTitle();
    }
  }

  function remember(review) {
    if (current) {
      const patch = { viewed: current.id };
      // Dismissal still quiets automatic tips; only intentional navigation reviews a card.
      if (isEditor && review) patch.reviewed = current.id;
      persist(patch);
    }
    current = null;
  }

  function close({ focus = true, review = false } = {}) {
    backdropPress = null;
    backdropRelease = null;
    remember(review);
    playback = [];
    archivePage = null;
    archiveFilter = 'all';
    contentObserver?.disconnect();
    dialog.close();
    if (focus && firstClosePending) {
      firstClosePending = false;
      requestAnimationFrame(() => {
        if (!dialog.open && !document.querySelector('dialog[open]')) onFirstClose?.();
      });
    }
    if (focus) {
      const target = returnFocus === shortcut && !featureControlVisible(shortcut) ? fallbackFocus : returnFocus;
      if (featureControlVisible(target)) target.focus();
    }
    returnFocus = null;
  }

  function open(card = null, { keepFocus = false, dotShift = 0, anchorIndex } = {}) {
    dismissCoachMark();
    if (!dialog.open) returnFocus = document.activeElement;
    current = card;
    if (issue === 'unavailable' || issue === 'restartEmpty') issue = '';
    render({ keepFocus, dotShift, anchorIndex });
    if (!dialog.open) {
      dialog.showModal();
      if (!card && anchorIndex !== undefined) fitArchive(anchorIndex);
    }
    if (!keepFocus) focusTitle();
  }

  function showArchive() {
    // A reader may page through details before ever opening the archive.
    // Refit from six rows even if the window grew while the list was closed.
    const index = current ? archiveCards().indexOf(current) : -1;
    const anchorIndex = index >= 0 ? index : (archivePage ?? 0) * pageSize;
    pageSize = ARCHIVE_PAGE_SIZE;
    archivePage = Math.floor(anchorIndex / pageSize);
    remember(true);
    playback = [];
    open(null, { anchorIndex });
  }

  function startPlayback(cards, first = cards[0]) {
    playback = cards;
    open(first);
  }

  function selectCard(card) {
    if (!card || card === current) return;
    const previousStart = dotWindowStart(playback.indexOf(current));
    const start = dotWindowStart(playback.indexOf(card));
    const dotsVisible = dialog.querySelector('.maw-feature-dots')?.getClientRects().length;
    const dotShift = dotsVisible && matchMedia('(prefers-reduced-motion: no-preference)').matches
      ? Math.sign(start - previousStart) : 0;
    remember(true);
    open(card, { keepFocus: true, dotShift });
  }

  function turn(delta) {
    if (!current) return;
    const index = playback.indexOf(current);
    if (index >= 0) selectCard(playback[index + delta]);
  }

  function useAction() {
    if (!current) return;
    const action = actions[current.action];
    if (!list().includes(current)) {
      issue = 'unavailable';
      refreshDialogState();
      return;
    }
    if (!action.run) {
      showArchive();
      return;
    }
    close({ focus: false, review: true });
    action.run();
  }

  function pageArrow(delta, label, control, disabled, click) {
    const arrow = button(chevron(delta), click, 'maw-feature-page-arrow');
    arrow.setAttribute('aria-label', label);
    arrow.dataset.featureControl = control;
    arrow.disabled = disabled;
    return arrow;
  }

  function turnArchive(delta) {
    archivePage += delta;
    render({ keepFocus: true });
  }

  function render({ keepFocus = false, dotShift = 0, anchorIndex, focusSource } = {}) {
    const labels = copy();
    const card = current;
    dialog.dataset.card = card?.id ?? '';
    const previousFocus = keepFocus ? (focusSource ?? document.activeElement) : null;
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
    const controls = el('div', 'maw-feature-footer-controls');
    const archivePreferences = card ? null : el('div', 'maw-feature-archive-preferences');
    let pagedArchive = false;
    let filterLabel;
    const releaseVersion = (item, detail = false) => {
      if (!item?.sinceVersion) return '';
      const label = labels.releaseVersion;
      const badge = el('span', 'maw-feature-version-badge', item.sinceVersion);
      if (sameReleaseSeries(item.sinceVersion, runtimeVersion)) badge.dataset.currentSeries = '';
      badge.dataset.title = `${label} ${item.sinceVersion}`;
      if ('currentSeries' in badge.dataset) badge.dataset.title += ` · ${labels.currentSeries}`;
      return el('small', 'maw-feature-version', ...(detail ? [] : [label, ' ']), badge);
    };
    if (card) {
      const text = labels[card.copy][1];
      const description = typeof text === 'string' ? el('p', 'maw-feature-description', text)
        : el('div', 'maw-feature-description maw-feature-paragraphs', ...text.map(descriptionBlock));
      description.id = 'maw-feature-description';
      dialog.setAttribute('aria-describedby', description.id);
      const story = el('div', 'maw-feature-story', description);
      const layout = el('div', 'maw-feature-layout', story);
      const demo = card.demo && renderFeatureDemo(el, labels, card, keyLabel);
      if (demo) layout.append(demo);
      main.append(layout);
      const actionsRow = el('div', 'maw-feature-actions');
      if (card.action) {
        const primary = button(labels[card.copy][2], useAction, 'maw-feature-primary');
        primary.dataset.featureControl = 'primary';
        (isEditor ? story : actionsRow).append(primary);
      }
      const all = button(labels.all, showArchive);
      all.dataset.featureControl = 'archive';
      const allHint = el('span', 'maw-feature-all-tooltip', labels.allHint);
      allHint.id = 'maw-feature-all-tooltip';
      allHint.setAttribute('role', 'tooltip');
      all.setAttribute('aria-describedby', allHint.id);
      actionsRow.append(el('div', 'maw-feature-all-control', all, allHint));
      controls.append(actionsRow);
      const index = playback.indexOf(card);
      if (playback.length > 1 && index >= 0) {
        const previous = pageArrow(-1, labels.previous, 'previous', index === 0, () => turn(-1));
        const next = pageArrow(1, labels.next, 'next', index === playback.length - 1, () => turn(1));
        const start = dotWindowStart(index);
        const dots = playback.slice(start, start + DETAIL_DOT_LIMIT).map((item, offset) => {
          const pageIndex = start + offset;
          const label = labels.page(pageIndex + 1, labels[item.copy][0]);
          const dot = button('', () => selectCard(item), 'maw-feature-dot');
          dot.setAttribute('aria-label', label);
          dot.title = label;
          dot.dataset.featureControl = item.id;
          if (item === card) dot.setAttribute('aria-current', 'true');
          return dot;
        });
        const track = el('div', 'maw-feature-dots', ...dots);
        if (dotShift) track.dataset.shift = dotShift > 0 ? 'forward' : 'backward';
        const positionText = labels.position(index + 1, playback.length);
        const position = el('span', 'maw-feature-page-position', positionText);
        const ratio = el('span', 'maw-feature-page-ratio', `${index + 1}/${playback.length}`);
        ratio.style.minInlineSize = `${String(playback.length).length * 2 + 1}ch`;
        position.setAttribute('aria-hidden', 'true');
        ratio.setAttribute('aria-hidden', 'true');
        const pager = el('div', 'maw-feature-pager maw-feature-detail-pager', previous, track, position, next, ratio);
        pager.setAttribute('role', 'group');
        pager.setAttribute('aria-label', `${labels.pages} · ${positionText}`);
        controls.append(pager);
      }
    } else {
      dialog.removeAttribute('aria-describedby');
      const availableCards = list();
      const series = featureReleaseSeries(availableCards);
      if (archiveFilter.startsWith(SERIES_FILTER) && !series.includes(archiveFilter.slice(SERIES_FILTER.length))) {
        archiveFilter = 'all';
        archivePage = 0;
      }
      const cards = archiveCards(availableCards);
      pagedArchive = availableCards.length > ARCHIVE_PAGE_SIZE;
      const pageCount = Math.ceil(cards.length / pageSize);
      archivePage = Math.max(0, Math.min(archivePage ?? 0, pageCount - 1));
      const start = archivePage * pageSize;
      const filter = el('select', '');
      filter.dataset.featureControl = 'filter';
      const option = (value, label) => {
        const item = el('option', '', label);
        item.value = value;
        item.disabled = !preferences && (value === 'read' || value === 'unread');
        return item;
      };
      filter.append(option('all', labels.archiveAll));
      if (series.length) {
        const group = el('optgroup', '', ...series.map(value => option(SERIES_FILTER + value, value)));
        group.label = labels.archiveSeries;
        filter.append(group);
      }
      filter.append(option('unread', labels.archiveUnread), option('read', labels.archiveRead),
        option('current', labels.archiveCurrent));
      filter.value = archiveFilter;
      filter.addEventListener('change', () => {
        archiveFilter = filter.value;
        archivePage = 0;
        render({ keepFocus: true, anchorIndex: 0 });
      });
      // Only measure on entry, filtering and resize. A partial last page
      // cannot tell us how many cards will fit on the preceding pages.
      const visible = pagedArchive && anchorIndex !== undefined ? cards : cards.slice(start, start + pageSize);
      const rows = visible.map(item => {

        const row = button('', () => {
          const eligible = archiveCards();
          if (eligible.includes(item)) startPlayback(eligible, item);
          else { issue = 'unavailable'; render({ keepFocus: true }); }
        }, 'maw-feature-row');
        row.dataset.featureRow = item.id;
        row.dataset.featureControl = item.id;
        row.append(el('span', '', el('strong', '', labels[item.copy][0]), releaseVersion(item)),
          el('small', 'maw-feature-row-badge'), el('span', 'maw-feature-row-arrow', '›'));
        row.lastElementChild.setAttribute('aria-hidden', 'true');
        return el('li', '', row);
      });
      filterLabel = el('label', 'maw-feature-filter', el('span', '', labels.archiveFilter), filter);
      main.append(el('p', 'maw-feature-description', labels.archiveHint),
        cards.length ? el('ul', 'maw-feature-list', ...rows)
          : el('p', 'maw-feature-empty', availableCards.length ? labels.archiveNoMatches : labels.empty));
      if (pageCount > 1) {
        const previous = pageArrow(-1, labels.archivePrevious, 'archive-previous', archivePage === 0, () => turnArchive(-1));
        const next = pageArrow(1, labels.archiveNext, 'archive-next', archivePage === pageCount - 1, () => turnArchive(1));
        const position = el('span', 'maw-feature-page-position', labels.archivePosition(archivePage + 1, pageCount));
        position.id = 'maw-feature-archive-position';
        for (const arrow of [previous, next]) arrow.setAttribute('aria-describedby', position.id);
        const pager = el('div', 'maw-feature-pager maw-feature-archive-pager', previous, position, next);
        pager.setAttribute('role', 'group');
        pager.setAttribute('aria-label', labels.archivePages);
        controls.append(pager);
      }
      const restart = button(labels.restart, restartViewing, 'maw-feature-restart');
      restart.dataset.featureControl = 'restart';
      const hint = el('span', 'maw-feature-restart-tooltip', labels.restartHint);
      hint.id = 'maw-feature-restart-tooltip';
      hint.setAttribute('role', 'tooltip');
      restart.setAttribute('aria-describedby', hint.id);
      archivePreferences.append(restart, hint);
      controls.append(archivePreferences);
    }
    const check = el('input');
    check.type = 'checkbox';
    check.dataset.featureControl = 'pref';
    check.addEventListener('change', () => {
      deferred = true;
      void persist({ enabled: check.checked });
    });
    (archivePreferences || controls).append(
      el('label', 'maw-feature-preference maw-feature-outlined-toggle', check, el('span', '', labels.autoShow)),
    );
    footer.append(controls);
    main.append(status);
    const contentSlot = card && !isEditor ? el('div', 'maw-feature-scroll-frame', main) : main;
    const frame = el('div', pagedArchive ? 'maw-feature-frame maw-feature-paged-archive' : 'maw-feature-frame',
      el('header', 'maw-feature-header',
        el('div', '', el('p', 'maw-feature-kicker', `${labels.title} / ${labels[surface]}`),
           el('div', 'maw-feature-title-row', title, releaseVersion(card, true))), closeButton),
      contentSlot, footer);
    if (filterLabel) {
      if (isEditor) closeButton.before(filterLabel);
      else main.firstElementChild.after(filterLabel);
    }
    contentObserver?.disconnect();
    dialog.replaceChildren(...(card && mascot ? [mascot, frame] : [frame]));
    if (card && !isEditor) {
      const updateFade = () => {
        main.toggleAttribute('data-fade-top', main.scrollTop > 1);
        main.toggleAttribute('data-fade-bottom', main.scrollTop + main.clientHeight < main.scrollHeight - 1);
        contentSlot.toggleAttribute('data-fade-top', main.hasAttribute('data-fade-top'));
        contentSlot.toggleAttribute('data-fade-bottom', main.hasAttribute('data-fade-bottom'));
      };
      main.addEventListener('scroll', updateFade, { passive: true });
      requestAnimationFrame(updateFade);
      contentObserver = new ResizeObserver(updateFade);
      contentObserver.observe(main);
    }
    refreshDialogState();
    if (!card && dialog.open && anchorIndex !== undefined && fitArchive(anchorIndex, previousFocus)) return;
    if (keepFocus) {
      const nextFocus = [...dialog.querySelectorAll('[data-feature-control]')]
        .find(node => node.dataset.featureControl === previousFocus?.dataset.featureControl);
      if (featureControlVisible(nextFocus)) nextFocus.focus();
      else {
        const currentDot = previousFocus?.matches('.maw-feature-dot') && dialog.querySelector('.maw-feature-dot[aria-current]');
        if (currentDot && featureControlVisible(currentDot)) currentDot.focus();
        else focusTitle();
      }
    }
  }

  // Measure the available space after layout, including wrapped header and footer.
  // Use the tallest row, including wrapped titles and badges, to keep
  // pagination stable in both directions. The measurement render is synchronous.
  function fitArchive(anchorIndex, focusSource = document.activeElement) {
    const content = dialog.querySelector('.maw-feature-paged-archive .maw-feature-content');
    const list = content?.querySelector('.maw-feature-list');
    if (!list?.children.length) return false;
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const rowHeight = Array.from(list.children).reduce((max, row) => Math.max(max, row.getBoundingClientRect().height), 0);
    const available = list.getBoundingClientRect().height + content.clientHeight - content.scrollHeight;
    const capacity = Math.floor((available + gap + 0.5) / (rowHeight + gap || 1));
    pageSize = Math.min(ARCHIVE_PAGE_SIZE, Math.max(1, capacity));
    archivePage = Math.floor(anchorIndex / pageSize);
    render({ keepFocus: true, focusSource });
    return true;
  }
  window.addEventListener('resize', () => {
    if (!dialog.open || current || !dialog.querySelector('.maw-feature-paged-archive')) return;
    const focusedId = document.activeElement?.dataset.featureRow;
    const index = focusedId ? archiveCards().findIndex(card => card.id === focusedId) : -1;
    const anchorIndex = index >= 0 ? index : archivePage * pageSize;
    pageSize = ARCHIVE_PAGE_SIZE;
    archivePage = Math.floor(anchorIndex / pageSize);
    render({ keepFocus: true, anchorIndex });
  });

  async function openFromEntry(event) {
    const trigger = event.currentTarget;
    deferred = true;
    await read;
    await writeTail;
    // Another modal can open while preferences are loading or a write is finishing.
    if (document.querySelector('dialog[open], .modal-mask.show')
        || [...document.querySelectorAll('[aria-modal="true"]')].some(featureControlVisible)) return;
    if (preferences) {
      const cards = list();
      const unread = cards.filter(card => isUnread(card.id));
      startPlayback(unread.length ? unread : latestFeatures(cards));
    } else showArchive();
    returnFocus = trigger;
  }
  entry.addEventListener('click', openFromEntry);
  shortcut?.addEventListener('click', openFromEntry);
  const updateLanguage = () => {
    if (surface === 'launcher') entry.textContent = copy().title;
    if (dialog.open) render({ keepFocus: true, anchorIndex: current ? undefined : archivePage * pageSize });
    else refreshDialogState();
  };
  if (languageEvent) document.addEventListener(languageEvent, updateLanguage);
  else new MutationObserver(updateLanguage).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  updateLanguage();
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  // A click retargets to the common ancestor when a drag starts inside and
  // ends outside (or vice versa). Require both real pointer endpoints to be
  // on the backdrop, outside the dialog's own bounds.
  const onBackdrop = event => {
    const box = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < box.left || event.clientX >= box.right
      || event.clientY < box.top || event.clientY >= box.bottom);
  };
  window.addEventListener('pointerdown', event => {
    backdropPress = null;
    backdropRelease = null;
    if (dialog.open && event.isTrusted && event.isPrimary && event.button === 0 && onBackdrop(event)) {
      backdropPress = event.pointerId;
    }
  }, true);
  window.addEventListener('pointerup', event => {
    backdropRelease = dialog.open && event.isTrusted && event.isPrimary && event.button === 0
      && backdropPress === event.pointerId && onBackdrop(event) ? event.pointerId : null;
    backdropPress = null;
  }, true);
  window.addEventListener('pointercancel', () => { backdropPress = null; backdropRelease = null; }, true);
  window.addEventListener('blur', () => { backdropPress = null; backdropRelease = null; });
  dialog.addEventListener('click', event => {
    const closeBackdrop = dialog.open && event.target === dialog && event.isTrusted && event.button === 0
      && event.detail > 0 && backdropRelease !== null && onBackdrop(event)
      && (event.pointerId === undefined || event.pointerId === backdropRelease);
    backdropRelease = null;
    if (dialog.open && event.target === dialog) event.stopPropagation();
    if (closeBackdrop) close();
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
      const controls = [...dialog.querySelectorAll('button, input, select')].filter(featureControlVisible);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey ? document.activeElement === first || document.activeElement === dialog.querySelector('h2')
        : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  }, true);

  function checkStartupWindow() {
    if (!startup?.active()) { clearInterval(timer); return; }
    if (pendingRead) return;
    if (deferred || !preferences || !preferences.enabled
        || !features.some(card => card.surface === surface && card.promoted && isUnread(card.id)
          && !preferences.seen.includes(card.id))) {
      startup.finish();
      clearInterval(timer);
      return;
    }
    if (!document.hasFocus() || dialog.open
        || document.querySelector('.mawe-tooltip[aria-hidden="false"]') || !readyAndIdle()) return;
    const unread = list().filter(card => isUnread(card.id));
    const candidate = recommendFeature(unread, preferences, shown, used);
    if (candidate) {
      shown = true;
      startup.finish();
      clearInterval(timer);
      startPlayback(unread, candidate);
    }
  }
  if (startup?.active()) timer = window.setInterval(checkStartupWindow, 250);
  return refreshDialogState;
}
