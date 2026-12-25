// Additive, local export snapshot. Do not persist a proprietary project or
// treat the manifest as proof that a third-party editor imported its outputs.

export const WORKBENCH_FPS = Object.freeze(['24', '25', '30', '30000/1001', '50', '60', '60000/1001']);

export function sourceFrameRate(metadata) {
  const ratio = /^(\d{1,9})\/([1-9]\d{0,8})$/.exec(metadata?.video_fps_ratio || '');
  if (ratio) {
    const numerator = Number(ratio[1]), denominator = Number(ratio[2]);
    if (numerator > 0 && (!Number.isFinite(metadata.video_fps)
        || Math.abs(numerator / denominator - metadata.video_fps) < 0.011)) {
      return Object.freeze({ numerator, denominator, hasRatio: true });
    }
    return null;
  }
  const numerator = metadata?.video_fps;
  return Number.isSafeInteger(numerator) && numerator > 0
    ? Object.freeze({ numerator, denominator: 1, hasRatio: false }) : null;
}

export function workbenchFpsForSource(source) {
  return WORKBENCH_FPS.find(rate => {
    const [n, d = 1] = rate.split('/').map(Number);
    return source && source.numerator * d === source.denominator * n;
  }) || '';
}

// Distinguish three different things: current ASS output's font names, the
// local font lookup result, and actual rendering in the final consumer.
export function summarizeWorkbenchAssFonts(assPlan, fontAliases, replacements = []) {
  const families = new Set();
  const glyphFallbacks = new Map();
  const unresolved = new Map();
  for (const slice of assPlan?.slices || []) {
    for (const item of slice.items) {
      const primary = item.style?.fontName;
      if (primary) families.add(primary);
      for (const run of item.runs || []) {
        if (run.fontName) families.add(run.fontName);
        if (run.fontFallbackStatus === 'managed' && run.fontName && primary && run.fontName !== primary) {
          glyphFallbacks.set(JSON.stringify([primary, run.fontName]), { from: primary, to: run.fontName });
        } else if (run.fontFallbackStatus && run.fontFallbackStatus !== 'managed') {
          unresolved.set(JSON.stringify([primary, run.fontFallbackStatus]), {
            family: primary || null, reason: run.fontFallbackStatus,
          });
        }
      }
    }
  }
  const listed = [...families].sort();
  const aliasesAvailable = Boolean(fontAliases?.loaded?.());
  return Object.freeze({
    mode: 'ass-fonts',
    families: Object.freeze(listed),
    aliasesAvailable,
    coverageAvailable: Boolean(fontAliases?.coverageAvailable?.()),
    unmatchedFamilies: Object.freeze(aliasesAvailable ? listed.filter(family => !fontAliases.canonicalFor(family)) : []),
    nameReplacements: Object.freeze(replacements.map(({ from, to }) => Object.freeze({ from, to }))),
    glyphFallbacks: Object.freeze([...glyphFallbacks.values()].map(Object.freeze)),
    unresolved: Object.freeze([...unresolved.values()].map(Object.freeze)),
    consumerRendering: 'unverified',
  });
}

export function sameWorkbenchBinding(expected, actual) {
  return actual.length === expected.length && expected.every((value, index) => Object.is(value, actual[index]));
}

export function workbenchAsset(key, filename, format, tracks, content) {
  return Object.freeze({ key, filename, format, tracks: Object.freeze([...tracks]), content });
}

export function makeWorkbenchManifest({ intent, timeline, audio, fonts, outputs, notes }) {
  return Object.freeze({
    schema: 'moy.asr.export_workbench.v1',
    intent,
    state: 'planned',
    timeline,
    audio,
    fonts,
    outputs: Object.freeze(outputs.map(({ filename, format, tracks }) => Object.freeze({ filename, format, tracks }))),
    notes: Object.freeze([...notes]),
    // #589 completion receipts are separate. Files in this plan might not be saved.
    targetValidation: intent === 'resolve' ? 'import-not-verified' : 'target-rendering-not-verified',
  });
}
