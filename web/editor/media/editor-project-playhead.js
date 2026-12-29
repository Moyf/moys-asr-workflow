// Bounded local playhead recall for Server-owned media only. It never saves the MOSP.
const STORAGE_KEY = 'mawe.recent-playheads.v1';
const MAX_ENTRIES = 12;
const POLICY_KEY = 'mawe.recent-playheads-policy.v1';
const boundPlayers = new WeakSet();
const explicitSeeks = new WeakSet();

export function preferExplicitSeek(player) {
  if (player) explicitSeeks.add(player);
}

function readPolicy(store) {
  const policy = JSON.parse(store.getItem(POLICY_KEY) || 'null');
  return typeof policy?.enabled === 'boolean' && /^[0-9]+$/.test(policy.revision) ? policy : null;
}

export function syncProjectPlaybackPrivacy(storage, enabled, revision) {
  if (typeof enabled !== 'boolean' || !/^[0-9]+$/.test(revision)) return;
  try {
    const store = storage();
    const saved = readPolicy(store);
    // Unknown read/error means stop recording even if we cannot assign a newer revision.
    if (!enabled && revision === '0' && saved) revision = saved.revision;
    // Older pages cannot undo a disable they did not know about.
    if (!saved || BigInt(revision) > BigInt(saved.revision)
        || (revision === saved.revision && !enabled && saved.enabled)) {
      store.setItem(POLICY_KEY, JSON.stringify({ enabled, revision }));
    }
    if (readPolicy(store)?.enabled === false) store.removeItem(STORAGE_KEY);
  } catch (_) { /* disabled/expired local storage is not an editor error */ }
}

function readPositions(storage) {
  try {
    const rows = JSON.parse(storage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(rows) ? rows.slice(0, MAX_ENTRIES) : [];
  } catch (_) {
    return [];
  }
}

export function bindProjectPlaybackPosition(player, key, isCurrent, seek, storage) {
  if (!key || boundPlayers.has(player)) return;
  boundPlayers.add(player);
  let restored = false;
  let lastWriteAt = 0;
  function restore() {
    if (restored || !isCurrent() || !Number.isFinite(player.duration) || player.duration <= 0) return;
    restored = true;
    // A protocol link can seek synchronously before queued startup work.
    if (explicitSeeks.has(player)) return;
    let rows;
    try {
      const store = storage();
      if (readPolicy(store)?.enabled === false) return;
      rows = readPositions(store);
    } catch (_) { return; }
    const row = rows.find((item) => item?.key === key);
    if (row && Number.isFinite(row.position) && row.position > 0 && row.position < player.duration - 0.1
        && Number.isFinite(row.duration) && Math.abs(row.duration - player.duration) < 0.1) {
      seek(row.position);
    }
  }
  function remember(force = false) {
    if (!restored || !isCurrent() || !Number.isFinite(player.duration) || player.duration <= 0) return;
    const position = player.currentTime;
    if (!Number.isFinite(position) || position < 0) return;
    const now = Date.now();
    if (!force && now - lastWriteAt < 2500) return;
    lastWriteAt = now;
    try {
      const store = storage();
      if (readPolicy(store)?.enabled === false) return;
      const rows = readPositions(store).filter((item) => item?.key && item.key !== key);
      const result = [{ key, position, duration: player.duration }, ...rows].slice(0, MAX_ENTRIES);
      store.setItem(STORAGE_KEY, JSON.stringify(result));
    } catch (_) { /* disabled/expired local storage is not an editor error */ }
  }
  player.addEventListener('loadedmetadata', restore);
  player.addEventListener('durationchange', restore);
  player.addEventListener('timeupdate', () => remember());
  player.addEventListener('seeked', () => remember(true));
  player.addEventListener('pause', () => remember(true));
  // The initial server player is the only eligible instance, so at most one listener per page.
  window.addEventListener('pagehide', () => remember(true));
  if (player.readyState >= 1) queueMicrotask(restore);
}
