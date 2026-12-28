// Order determines both archive paging and recommendation priority.
export const features = [
  { id: 'new-feats-hub', surface: 'editor', sinceVersion: null, promoted: true,
    copy: 'editorHub', demo: 'editorHub', action: 'helpEntry' },
  { id: 'export-without-gaps', surface: 'editor', sinceVersion: '1.13.0', promoted: true,
    copy: 'gaps', demo: 'gaps', action: 'locateGap' },
  { id: 'subtitle-only-timeline', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'subtitleOnlyTimeline', demo: 'subtitleOnly' },
  { id: 'command-palette', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'commandPalette', demo: 'commandPalette', action: 'commandEntry' },
  { id: 'subtitle-boundary-keys', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'subtitleBoundaryKeys', demo: 'boundaryKeys' },
  { id: 'restore-part-of-gap', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'restorePartOfGap', demo: 'restoreGap' },
  { id: 'preview-safe-areas', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'previewSafeAreas', demo: 'safeAreas', action: 'safeAreaSettings' },
  { id: 'multi-track-drag-preview', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'multiTrackDragPreview', demo: 'trackDrag' },
  { id: 'text-timing', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'textTiming', demo: 'textTiming', action: 'textTimingEntry' },
  { id: 'preview-audio-track', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'previewAudioTrack', demo: 'audioTrack', action: 'previewAudioEntry' },
  { id: 'cue-format-shortcuts', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'cueFormatShortcuts', demo: 'format' },
  { id: 'overlay-cue-editing', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'overlayCueEditing', demo: 'overlay', action: 'overlayEntry' },
  { id: 'marker-quick-edit', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'markerQuickEdit', demo: 'marker', action: 'markerEntry' },
  { id: 'split-trim-preview', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'splitTrimPreview', demo: 'symbols', action: 'splitTrimSettings' },
  { id: 'merge-forge', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'mergeForge', demo: 'forge', action: 'mergeForgeSettings' },
  { id: 'notice-stack', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'noticeStack', demo: 'notices' },
  { id: 'editor-performance-report', surface: 'editor', sinceVersion: '1.14.0', promoted: false,
    copy: 'editorPerformanceReport', demo: 'performanceReport', action: 'diagnosticsSettings' },
  { id: 'launcher-new-feats-hub', surface: 'launcher', sinceVersion: null, promoted: true,
    copy: 'launcherHub', demo: 'hub', action: 'browse' },
  { id: 'transcript-comparison', surface: 'launcher', sinceVersion: '1.14.0', promoted: false,
    action: 'comparisonEntry', copy: 'transcriptComparison', demo: 'compare' },
  { id: 'sample-project', surface: 'launcher', sinceVersion: '1.14.0', promoted: false,
    copy: 'sampleProject', action: 'sampleEntry' },
  { id: 'test-and-save-key', surface: 'launcher', sinceVersion: '1.14.0', promoted: false,
    copy: 'testAndSaveKey', action: 'keyEntry' },
  { id: 'local-prepare-plan', surface: 'launcher', sinceVersion: '1.14.0', promoted: false,
    copy: 'localPreparePlan', demo: 'prepare', action: 'localPlanSettings' },
  { id: 'launcher-updates', surface: 'launcher', sinceVersion: '1.14.0', promoted: false,
    copy: 'launcherUpdates', action: 'updateSettings' },
];

function parseVersion(version) {
  return typeof version === 'string' && /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version.trim());
}

export function releaseSeries(version) {
  const parsed = parseVersion(version);
  return parsed ? `${parsed[1]}.${parsed[2]}` : null;
}
export function sameReleaseSeries(left, right) {
  const series = releaseSeries(left);
  return series !== null && series === releaseSeries(right);
}

export function featureReleaseSeries(cards) {
  const series = cards.map(card => releaseSeries(card.sinceVersion)).filter(value => value !== null);
  return [...new Set(series)].sort((a, b) => compareVersions(`${b}.0`, `${a}.0`));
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

function availableInVersion(version, sinceVersion) {
  if (compareVersions(version, sinceVersion) !== -1) return true;
  const running = parseVersion(version);
  const introduced = parseVersion(sinceVersion);
  // Prereleases may preview the final release's cards, but not later patches
  // or newer prerelease stages. Keep SemVer comparison and sorting unchanged.
  return Boolean(running && introduced && running[4] && !introduced[4]
    && running[1] === introduced[1] && running[2] === introduced[2] && running[3] === introduced[3]);
}

export function listFeatures({ surface, version, available }, registry = features) {
  return registry.filter(card => card.surface === surface
    && (!card.sinceVersion || availableInVersion(version, card.sinceVersion))
    && available(card));
}

export function latestFeatures(cards) {
  // Equal releases keep catalog order; a card without release metadata follows versioned cards.
  return [...cards].sort((a, b) => compareVersions(b.sinceVersion, a.sinceVersion)
    ?? Number(Boolean(parseVersion(b.sinceVersion))) - Number(Boolean(parseVersion(a.sinceVersion)))).slice(0, 5);
}

export function recommendFeature(cards, preferences, alreadyShown, used = () => false) {
  if (!preferences || !preferences.enabled || alreadyShown) return null;
  return cards.find(card => card.promoted && !preferences.seen.includes(card.id) && !used(card)) || null;
}
