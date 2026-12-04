function hubDemo(el, copy, card) {
  const entry = card.surface === 'editor' ? [copy.settings, copy.about, copy.title] : [copy.launcher, copy.title];
  return [
    el('p', 'maw-feature-demo-path', entry.join(' → ')),
    el('div', 'maw-feature-demo-paper',
      el('strong', '', copy.all),
      el('div', 'maw-feature-demo-pref', el('span', 'maw-feature-demo-switch', ''),
        card.surface === 'editor' ? copy.editorAuto : copy.launcherAuto),
      el('div', 'maw-feature-demo-item', copy[card.copy][0], el('span', '', ' → '))),
  ];
}

function gapsDemo(el, copy) {
  function tracks(label, checked) {
    return el('div', 'maw-feature-demo-paper',
      el('p', 'maw-feature-demo-track-label', label),
      el('div', `maw-feature-demo-timeline${checked ? ' compact' : ''}`,
        el('span', '', `${copy.demoCue} A`), el('span', '', `${copy.demoCue} B`)));
  }
  return [
    el('p', 'maw-feature-demo-path', copy.exportOption),
    el('strong', '', copy.exportPreview),
    tracks(copy.keepGaps, false),
    tracks(copy.skipGaps, true),
  ];
}

function pathsDemo(el, copy) {
  return [
    el('p', 'maw-feature-demo-path', 'interview.mosp →'),
    el('div', 'maw-feature-demo-paper', el('strong', '', copy.withPath),
      el('code', '', 'D:/Demo/interview.mosp')),
    el('div', 'maw-feature-demo-paper', el('strong', '', copy.withoutPath),
      el('code', '', 'interview.mosp')),
  ];
}

export function renderFeatureDemo(el, copy, card) {
  const demos = { hub: hubDemo, gaps: gapsDemo, paths: pathsDemo };
  const content = demos[card.demo](el, copy, card);
  return el('div', 'maw-feature-demo', el('p', 'maw-feature-kicker', copy.demo), ...content);
}
