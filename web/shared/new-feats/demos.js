function hubDemo(el, copy, card) {
  const check = el('span', 'maw-feature-demo-check', '✓');
  check.setAttribute('aria-hidden', 'true');
  return [
    el('p', 'maw-feature-demo-path', [copy.launcher, copy.title].join(' → ')),
    el('div', 'maw-feature-demo-paper',
      el('strong', '', copy.all),
      el('div', 'maw-feature-demo-item maw-feature-browse', copy[card.copy][0], el('span', '', ' → '), demoPointer()),
      el('div', 'maw-feature-demo-pref', check, copy.autoShow)),
  ];
}

function demoPointer(className = '') {
  const pointer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  pointer.setAttribute('class', `maw-feature-demo-pointer ${className}`.trim());
  pointer.setAttribute('viewBox', '0 0 20 23');
  pointer.setAttribute('focusable', 'false');
  const pointerShape = document.createElementNS(pointer.namespaceURI, 'path');
  pointerShape.setAttribute('d', 'M2 2v17l4.6-4.5 3 6.5 3.2-1.5-3-6.2H17Z');
  pointer.append(pointerShape);
  return pointer;
}

function inertDemo(el, stage, hint) {
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  return [stage, el('p', 'maw-feature-demo-note', hint)];
}

function editorHubDemo(el, copy) {
  const titles = [copy.subtitleOnlyTimeline[0], copy.commandPalette[0]];
  const overview = el('div', 'maw-feature-intro-overview',
    el('strong', '', copy.all),
    el('div', 'maw-feature-demo-item maw-feature-intro-first', titles[0], ' ›', demoPointer()),
    el('div', 'maw-feature-demo-item', titles[1], ' ›'));
  const details = titles.map((title, index) => el('div', `maw-feature-intro-page maw-feature-intro-page-${index + 1}`,
    el('strong', '', title),
    el('p', '', copy.hubDemoDetails[index]),
    el('div', 'maw-feature-intro-controls',
      el('span', 'maw-feature-demo-item', copy.all),
      el('span', 'maw-feature-intro-dots',
        el('span', index === 0 ? 'active' : ''), el('span', index === 1 ? 'active' : '')),
      el('span', 'maw-feature-intro-next', '›', ...(index === 0 ? [demoPointer()] : [])))));
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-intro-demo', overview, ...details), copy.hubDemoHint);
}

function subtitleOnlyDemo(el, copy) {
  const ticks = ['00:00', '00:02', '00:04', '00:06'];
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-subtitle-demo',
    el('p', 'maw-feature-demo-path', copy.noMediaDemoLabel),
    el('strong', '', copy.subtitleOnlyDemoLabel),
    el('div', 'maw-feature-subtitle-ticks', ...ticks.map(tick => el('span', '', tick))),
    el('div', 'maw-feature-subtitle-track', ...copy.subtitleDemoCues.map(cue => el('span', '', cue)))),
  copy.subtitleOnlyDemoHint);
}

function textTimingDemo(el, copy) {
  const lines = copy.timingLines.map((line, index) => el('div', 'maw-feature-demo-item', `${index + 1}　${line}`));
  return inertDemo(el, el('div', 'maw-feature-demo-paper',
    ...lines,
    el('div', 'maw-feature-subtitle-ticks', ...['00:00', '00:02', '00:04', '00:06'].map(time => el('span', '', time))),
    el('div', 'maw-feature-subtitle-track', ...copy.timingLines.map(line => el('span', '', line)))),
  copy.timingHint);
}

function commandPaletteDemo(el, copy) {
  const icon = document.querySelector('#command-palette-open svg')?.cloneNode(true);
  const trigger = el('span', 'maw-feature-command-trigger', ...(icon ? [icon] : []), demoPointer());
  const query = el('span', 'maw-feature-command-query', copy.commandDemoQuery);
  query.style.setProperty('--command-typing-steps', String([...copy.commandDemoQuery].length));
  const panel = el('div', 'maw-feature-command-panel',
    el('div', 'maw-feature-demo-item', query),
    el('div', 'maw-feature-command-result', copy.commandDemoQuery, ' ', el('kbd', '', 'Enter')));
  const outcome = el('div', 'maw-feature-command-outcome',
    el('strong', '', `${copy.commandDemoSettings} → ${copy.commandDemoQuery}`),
    el('p', 'maw-feature-demo-item', '□ ', copy.commandDemoSetting));
  const stage = el('div', 'maw-feature-demo-paper maw-feature-command-demo',
    el('div', 'maw-feature-command-toolbar', trigger, copy.commandSearchLabel),
    el('div', 'maw-feature-command-view', panel, outcome));
  return inertDemo(el, stage, copy.commandDemoHint);
}

function gapsDemo(el, copy) {
  const toggle = checked => {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.tabIndex = -1;
    const state = checked ? 'maw-feature-gap-checked' : 'maw-feature-gap-unchecked';
    return el('span', `maw-feature-outlined-toggle ${state}`, box, el('span', '', copy.exportOption));
  };
  const rows = copy.gapExportRows.map(([full, trimmed]) => el('li', 'maw-feature-gap-row',
    el('span', 'maw-feature-gap-full', full), el('span', 'maw-feature-gap-trimmed', trimmed)));
  const stage = el('div', 'maw-feature-demo-paper maw-feature-gap-demo',
    el('div', 'maw-feature-gap-toggle', toggle(false), toggle(true), demoPointer('maw-feature-gap-pointer')),
    el('ul', 'maw-feature-gap-rows', ...rows));
  return inertDemo(el, stage, copy.gapExportDemoHint);
}

function boundaryKeysDemo(el, copy) {
  const [first, second] = copy.boundaryDemoCues;
  const caret = () => el('i', 'maw-feature-merge-caret');
  const cue = (index, state, ...text) => el('div', `onboarding-mini-cue ${state}`,
    el('b', '', index), el('span', '', ...text));
  const pair = (edge, atStart, label, key) => el('div', `maw-feature-merge-${edge}`,
    el('div', 'onboarding-mini-cues',
      atStart ? cue('1', '', first) : cue('1', 'selected', first, caret()),
      atStart ? cue('2', 'selected', caret(), second) : cue('2', '', second)),
    el('div', 'maw-feature-demo-step', el('span', '', label), el('kbd', '', key)));
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-merge-demo',
    pair('start', true, copy.boundaryDemoStart, 'Backspace'),
    pair('end', false, copy.boundaryDemoEnd, 'Delete'),
    el('div', 'maw-feature-merge-result', cue('1', 'merged', `${first} ${second}`),
      el('div', 'maw-feature-demo-step', copy.boundaryDemoResult))), copy.boundaryDemoHint);
}

function restoreGapDemo(el, copy) {
  const stage = el('div', 'maw-feature-demo-paper maw-feature-restore-demo',
    el('div', 'maw-feature-restore-ruler', ...['00:00', '00:05', '00:10'].map(time => el('span', '', time))),
    el('div', 'maw-feature-restore-track',
      el('span', 'waveform-gap-block maw-feature-restore-full'),
      el('span', 'waveform-gap-range-preview restore clipped maw-feature-restore-selection'),
      el('span', 'waveform-gap-block maw-feature-restore-left'),
      el('span', 'waveform-gap-block restored maw-feature-restore-middle'),
      el('span', 'waveform-gap-block maw-feature-restore-right'),
      el('span', 'maw-feature-restore-menu', copy.restoreDemoMenu),
      demoPointer('maw-feature-restore-pointer')),
    el('div', 'maw-feature-demo-step maw-feature-restore-status',
      el('span', 'maw-feature-restore-menu-step', el('kbd', '', 'Shift'), ' ', copy.restoreDemoMenuHint),
      el('span', 'maw-feature-restore-before', copy.restoreDemoBefore),
      el('span', 'maw-feature-restore-drag', el('kbd', '', 'Alt / Option'), ' ', copy.restoreDemoDrag),
      el('span', 'maw-feature-restore-after', copy.restoreDemoAfter)));
  return inertDemo(el, stage, copy.restoreDemoHint);
}

function safeAreasDemo(el, copy) {
  const guides = el('div', 'safe-area-guides',
    ...['outer', 'inner'].map(side => el('span', `safe-area-rect safe-area-${side}`)),
    ...['n', 's', 'w', 'e'].map(side => el('span', `safe-area-tick safe-area-tick-${side}`)));
  const toggle = checked => {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.tabIndex = -1;
    return el('label', 'toggle editor-settings-item', box, copy.commandDemoSetting);
  };
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-safe-demo',
    el('div', 'maw-feature-safe-toggle', toggle(false), toggle(true), demoPointer()),
    el('div', 'maw-feature-safety-stage', guides,
      el('span', 'maw-feature-safety-caption', copy.safeDemoCaption))), copy.safeDemoHint);
}

function trackDragDemo(el, copy) {
  const lane = (title, css, ...children) => el('div', 'maw-feature-demo-lane',
    el('span', '', title), el('div', `maw-feature-demo-track ${css}`, ...children));
  const moving = css => el('span', `maw-feature-drag-moving ${css}`, copy.dragDemoBound);
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-drag-demo',
    lane(copy.dragDemoMain, 'maw-feature-drag-main', moving(''), demoPointer('maw-feature-drag-pointer')),
    lane(copy.dragDemoSub, 'maw-feature-drag-sub', moving(''),
      el('span', 'maw-feature-drag-neighbor', copy.dragDemoNeighbor),
      el('span', 'waveform-drag-impact-range shorten maw-feature-drag-impact')),
    el('div', 'maw-feature-demo-step maw-feature-drag-status',
      el('span', 'maw-feature-drag-before', copy.dragDemoBefore),
      el('span', 'maw-feature-drag-preview', el('kbd', '', 'Alt'), ' ', copy.dragDemoPreview),
      el('span', 'maw-feature-drag-result', copy.dragDemoResult))), copy.dragDemoHint);
}

function performanceDemo(el, copy) {
  const check = el('input');
  check.type = 'checkbox';
  check.checked = true;
  const copyButton = el('button', 'editor-settings-about-entry', copy.diagnosticsDemoCopy, demoPointer());
  copyButton.type = 'button';
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-diagnostics-demo',
    el('p', 'maw-feature-demo-path', copy.diagnosticsDemoPath),
    el('div', 'editor-settings-field',
      el('label', 'toggle editor-settings-item', check, demoPointer(), el('span', '', copy.diagnosticsDemoToggle)),
      copyButton)), copy.diagnosticsDemoHint);
}

export function renderFeatureDemo(el, copy, card) {
  const demos = {
    hub: hubDemo, editorHub: editorHubDemo, subtitleOnly: subtitleOnlyDemo, commandPalette: commandPaletteDemo,
    gaps: gapsDemo, boundaryKeys: boundaryKeysDemo, restoreGap: restoreGapDemo, safeAreas: safeAreasDemo, trackDrag: trackDragDemo,
    textTiming: textTimingDemo, performanceReport: performanceDemo,
  };
  const content = demos[card.demo](el, copy, card);
  const panel = el('div', 'maw-feature-demo', ...content);
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', copy.demo);
  return panel;
}
