// Order determines both archive paging and recommendation priority.
export const features = [
  { id: 'new-feats-hub', surface: 'editor', sinceVersion: null, promoted: true,
    copy: 'editorHub', demo: 'hub', action: 'browse' },
  { id: 'export-without-gaps', surface: 'editor', sinceVersion: '1.13.0', promoted: true,
    copy: 'gaps', demo: 'gaps', action: 'gapOption' },
  { id: 'copy-file-path', surface: 'editor', sinceVersion: '1.13.0', promoted: false,
    copy: 'paths', demo: 'paths', action: 'fileName' },
  { id: 'launcher-new-feats-hub', surface: 'launcher', sinceVersion: null, promoted: true,
    copy: 'launcherHub', demo: 'hub', action: 'browse' },
];

function parseVersion(version) {
  return typeof version === 'string' && /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version.trim());
}

export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  const cmp = (x, y) => x === y ? 0 : x < y ? -1 : 1;
  for (let i = 1; i <= 3; i++) {
    const order = cmp(BigInt(a[i]), BigInt(b[i]));
    if (order) return order;
  }
  if (!a[4] || !b[4]) return cmp(Number(!a[4]), Number(!b[4]));
  const x = a[4].split('.');
  const y = b[4].split('.');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const nx = /^\d+$/.test(x[i]);
    const ny = /^\d+$/.test(y[i]);
    const order = nx && ny ? cmp(BigInt(x[i]), BigInt(y[i]))
      : nx !== ny ? cmp(Number(ny), Number(nx)) : cmp(x[i], y[i]);
    if (order) return order;
  }
  return cmp(x.length, y.length);
}

export function listFeatures({ surface, version, available }, registry = features) {
  return registry.filter(card => card.surface === surface
    && (!card.sinceVersion || compareVersions(version, card.sinceVersion) !== -1)
    && available(card));
}

export function recommendFeature(cards, preferences, alreadyShown, used = () => false) {
  if (!preferences || !preferences.enabled || alreadyShown) return null;
  return cards.find(card => card.promoted && !preferences.seen.includes(card.id) && !used(card)) || null;
}
