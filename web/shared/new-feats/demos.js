function hubDemo(el, copy, card) {
  const check = el('span', 'maw-feature-demo-check', '✓');
  const entry = el('div', 'maw-feature-intro-overview',
    el('strong', '', copy.launcher),
    el('div', 'maw-feature-demo-item maw-feature-intro-first', copy.title, demoPointer()));
  const detail = el('div', 'maw-feature-intro-page maw-feature-intro-page-1',
    el('strong', '', copy[card.copy][0]),
    el('div', 'maw-feature-demo-item maw-feature-intro-next', copy.all, demoPointer()));
  const overview = el('div', 'maw-feature-intro-page maw-feature-intro-page-2',
    el('strong', '', copy.all),
    el('div', 'maw-feature-demo-item', copy[card.copy][0], ' ›'),
    el('div', 'maw-feature-demo-pref', check, copy.autoShow));
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-intro-demo', entry, detail, overview), copy.launcherDemoHint);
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

// Two synthetic speech bursts; no editor canvas, media or project state is read.
function demoWaveform(alternate = false) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const signal = document.createElementNS(svg.namespaceURI, 'path');
  const peaks = alternate ? [
    1, 2, 1, 1, 1, 2, 1, 1, 2, 4, 8, 3, 10, 8, 6, 3, 1, 1, 1, 2, 6, 10, 4, 9,
    7, 8, 5, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 8, 6, 4, 10, 7, 4, 3, 2, 1,
  ] : [1, 1, 3, 6, 4, 10, 8, 4, 6, 4, 2, 1, 4, 7, 9, 5, 7, 3, 1, 1, 1, 1, 1, 1,
    2, 4, 8, 6, 10, 6, 3, 2, 1, 3, 6, 9, 7, 5, 3, 6, 4, 2, 5, 8, 4, 1, 1, 1];
  svg.setAttribute('class', 'maw-feature-waveform');
  svg.setAttribute('viewBox', '0 0 96 24');
  svg.setAttribute('preserveAspectRatio', 'none');
  signal.setAttribute('d', peaks.map((h, i) => `M${2 * i + 1} ${12 - h}v${h * 2}`).join(''));
  svg.append(signal);
  return svg;
}

function demoTimeline(el, cues, handle, ...background) {
  return el('div', 'maw-feature-mini-timeline',
    el('div', 'maw-feature-subtitle-ticks', ...['00:00', '00:02', '00:04', '00:06'].map(t => el('span', '', t))),
    el('div', 'maw-feature-subtitle-track', ...background,
      ...cues.map(text => el('span', 'maw-feature-mini-cue', text)), handle));
}

function subtitleOnlyDemo(el, copy) {
  const header = el('div', 'maw-feature-timeline-header',
    el('strong', '', copy.subtitleOnlyDemoLabel), el('small', '', copy.noMediaDemoLabel));
  return inertDemo(el, el('div', 'maw-feature-subtitle-demo',
    header, demoTimeline(el, copy.subtitleDemoCues, el('i', 'maw-feature-trim-handle'))), copy.subtitleOnlyDemoHint);
}

function textTimingDemo(el, copy) {
  const stage = (state, label, text, count) => el('div', `text-timing-stage maw-feature-timing-${state}`,
    el('div', 'text-timing-stage-meta',
      el('strong', 'text-timing-stage-label', label), el('small', 'text-timing-status', count)),
    el('div', 'text-timing-stage-text', text));
  const queue = el('div', 'maw-feature-timing-queue',
    stage('ready', copy.timingQueue, copy.timingLines.join('\n'), `${copy.timingLeft} 2 / 2`),
    stage('first', copy.timingNext, copy.timingLines[0], `${copy.timingLeft} 2 / 2`),
    stage('second', copy.timingNext, copy.timingLines[1], `${copy.timingLeft} 1 / 2`),
    stage('done', copy.timingPlaced, copy.timingLines.join('  ·  '), '2 / 2'),
    el('div', 'text-timing-progress-track', el('div', 'text-timing-progress-fill')));
  const icon = document.querySelector('#text-timing-toggle .text-timing-toggle-icon');
  const toggle = state => {
    const active = state === 'live';
    const button = el('button', `text-timing-toggle maw-feature-timing-${state}`,
      ...(icon ? [icon.cloneNode(true)] : []),
      el('span', 'text-timing-toggle-label', active ? copy.timingPause : copy.timingStart));
    button.type = 'button';
    button.tabIndex = -1;
    button.disabled = state === 'done';
    button.setAttribute('aria-pressed', String(active));
    return button;
  };
  const controls = el('div', 'maw-feature-timing-controls',
    toggle('ready'), toggle('live'), toggle('done'), demoPointer());
  const cursor = el('i', 'maw-feature-crosshair',
    el('b', 'text-timing-pointer maw-feature-timing-first', copy.timingLines[0]),
    el('b', 'text-timing-pointer maw-feature-timing-second', copy.timingLines[1]));
  return inertDemo(el, el('div', 'maw-feature-timing-demo', queue, controls,
    demoTimeline(el, copy.timingLines, cursor, demoWaveform())), copy.timingHint);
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
    el('div', 'maw-feature-restore-track', demoWaveform(),
      el('span', 'waveform-gap-block maw-feature-restore-full'),
      el('span', 'waveform-gap-range-preview restore clipped maw-feature-restore-selection'),
      el('span', 'waveform-gap-block maw-feature-restore-left'),
      el('span', 'waveform-gap-block restored maw-feature-restore-middle'),
      el('span', 'waveform-gap-block maw-feature-restore-right'),
      el('span', 'maw-feature-restore-menu', copy.restoreDemoMenu, demoPointer()),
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
  const moving = index => el('span', 'maw-feature-drag-moving', copy.dragDemoBound[index]);
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-drag-demo',
    lane(copy.dragDemoMain, 'maw-feature-drag-main', moving(0), demoPointer('maw-feature-drag-pointer')),
    lane(copy.dragDemoSub, 'maw-feature-drag-sub', moving(1),
      el('span', 'maw-feature-drag-neighbor', copy.dragDemoNeighbor),
      el('span', 'waveform-drag-impact-range shorten maw-feature-drag-impact')),
    el('div', 'maw-feature-demo-step maw-feature-drag-status',
      el('span', 'maw-feature-drag-before', copy.dragDemoBefore),
      el('span', 'maw-feature-drag-preview', el('kbd', '', 'Alt / Option'), ' ', copy.dragDemoPreview),
      el('span', 'maw-feature-drag-result', copy.dragDemoResult))), copy.dragDemoHint);
}

function performanceDemo(el, copy) {
  const box = checked => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.tabIndex = -1;
    return input;
  };
  const copyButton = el('button', 'editor-settings-about-entry', copy.diagnosticsDemoCopy, demoPointer());
  copyButton.type = 'button';
  copyButton.tabIndex = -1;
  return inertDemo(el, el('div', 'maw-feature-demo-paper maw-feature-diagnostics-demo',
    el('p', 'maw-feature-demo-path', copy.diagnosticsDemoPath),
    el('div', 'editor-settings-field',
      el('div', 'toggle editor-settings-item',
        el('span', 'maw-feature-diagnostics-check', box(false), box(true), demoPointer()), copy.diagnosticsDemoToggle),
      el('div', 'maw-feature-diagnostics-action', copyButton,
        el('span', 'maw-feature-diagnostics-record', copy.diagnosticsDemoRecord),
        el('span', 'maw-feature-diagnostics-copied', copy.diagnosticsDemoCopied)))), copy.diagnosticsDemoHint);
}

// Correctly sized scene swaps keep text and controls still while the gesture
// plays. Only this illustrative subtree changes; never dispatch UI events.
function swap(el, ...scenes) {
  return el('div', 'maw-feature-swap', ...scenes);
}

function lesson(el, id, hint, ...parts) {
  return inertDemo(el, el('div', `maw-feature-demo-paper maw-feature-lesson maw-feature-${id}-demo`, ...parts), hint);
}

function audioTrackDemo(el, copy) {
  const track = i => copy.audioTrack + ' ' + i;
  const panel = el('div', 'maw-feature-audio-choice',
    swap(el, el('span', 'maw-feature-audio-old', track(1)), el('span', 'maw-feature-audio-new', track(2))),
    '⌄', demoPointer());
  const dropdown = el('div', 'maw-feature-audio-options',
    el('div', '', track(1)), el('div', 'maw-feature-option-active', track(2), demoPointer()));
  return lesson(el, 'audio', copy.audioHint,
    el('div', 'maw-feature-line', copy.audioMenu, panel),
    el('div', 'maw-feature-audio-waves', demoWaveform(), demoWaveform(true), dropdown,
      el('span', 'maw-feature-audio-loading', copy.audioLoading)),
    el('small', '', copy.audioProject, ' · 1'));
}

function formatDemo(el, copy, _card, keyLabel) {
  const emphasis = keyLabel('Ctrl(Cmd)+B');
  if (!emphasis) return null;
  const [before, word, after] = copy.formatWords;
  return lesson(el, 'format', copy.formatHint,
    el('div', 'maw-feature-sample-field', before, el('span', 'maw-feature-selection', word), after),
    el('kbd', '', emphasis));
}

function overlayDemo(el, copy, _card, keyLabel) {
  const start = keyLabel('Z'), end = keyLabel('X');
  if (!start || !end) return null;
  return lesson(el, 'overlay', copy.overlayHint,
    el('div', 'maw-feature-mode', copy.overlayToggle),
    el('div', 'maw-feature-layers', demoWaveform(),
      el('span', 'maw-feature-mini-cue', copy.overlaySample),
      el('span', 'maw-feature-mini-cue', copy.timingLines[1]), demoPointer()),
    el('div', 'maw-feature-line',
      el('span', '', el('kbd', '', start), ' ', copy.overlayStart),
      el('span', '', el('kbd', '', end), ' ', copy.overlayEnd)));
}

function markerDemo(el, copy) {
  const marker = el('div', 'maw-feature-marker-point', el('i', 'waveform-marker-point-shape'),
    swap(el, el('span', 'maw-feature-marker-add', copy.markerHover), el('span', 'maw-feature-marker-saved', copy.markerExample)));
  const popup = el('div', 'maw-feature-marker-popup', el('small', '', copy.markerName),
    el('div', 'maw-feature-line', el('span', 'maw-feature-sample-field', el('span', '', copy.markerExample)), el('kbd', '', 'Enter')));
  return lesson(el, 'marker', copy.markerHint,
    el('div', 'maw-feature-line', el('span', 'maw-feature-mode', copy.markerToggle), el('kbd', '', 'M')),
    el('div', 'maw-feature-marker-lane', marker, demoWaveform(), demoPointer(), popup));
}

function trimDemo(el, copy) {
  return lesson(el, 'symbols', copy.trimHint,
    el('span', '', copy.trimInput),
    el('div', 'maw-feature-sample-field', el('span', '', '…'), el('span', '', ' …')),
    el('span', '', copy.trimOutput), el('bdi', 'maw-feature-symbol-chip', '…'));
}

function forgeDemo(el, copy) {
  const [a, b] = copy.forgePair;
  return lesson(el, 'forge', copy.forgeHint,
    el('div', 'maw-feature-forge-option', el('i', '', '✓'), copy.forgeSetting, demoPointer()),
    swap(el, el('div', 'maw-feature-forge-pair', el('span', '', a), el('span', '', b)),
      el('div', 'maw-feature-forge-merged', a, b)),
    el('kbd', '', 'Backspace'));
}

function noticesDemo(el, copy) {
  return lesson(el, 'notices', copy.noticeHint,
    el('div', 'maw-feature-notices',
      ...copy.noticeExamples.map(text => el('span', 'hint-card hint-success', text)), demoPointer()),
    swap(el, el('small', 'maw-feature-paused', copy.noticePaused), el('small', 'maw-feature-resumed', copy.noticeRunning)));
}

function compareDemo(el, copy) {
  const sample = (side, start) => el('div', 'maw-feature-line',
    el('strong', '', side), el('span', '', copy.compareExample), el('code', '', start + ' — 00:00:02.000'));
  return lesson(el, 'compare', copy.compareHint,
    el('strong', '', copy.compareGroup),
    el('div', 'maw-feature-line', el('span', 'maw-feature-demo-item', copy.compareText),
      el('span', 'maw-feature-demo-item', copy.compareTime, demoPointer())),
    el('div', 'maw-feature-compare-result',
      sample('A', '00:00:01.000'), sample('B', '00:00:01.200'), el('strong', '', 'Δ +200 ms / +0 ms')));
}

function prepareDemo(el, copy) {
  const status = (present, item) => el('span', present ? 'maw-feature-ready' : 'maw-feature-needed',
    present ? copy.planReady : copy.planNeeded, ' · ', item);
  return lesson(el, 'prepare', copy.planHint,
    el('strong', '', '▾ ', copy.planHeading), status(true, copy.planRuntime),
    swap(el, status(false, copy.planWeights), status(true, copy.planWeights)),
    swap(el, el('span', 'maw-feature-plan-run', copy.planRun, demoPointer()),
      el('span', 'maw-feature-plan-working', copy.planChecking),
      el('span', 'maw-feature-plan-result', copy.planVerify)));
}

export function renderFeatureDemo(el, copy, card, keyLabel) {
  const demos = {
    hub: hubDemo, editorHub: editorHubDemo, subtitleOnly: subtitleOnlyDemo, commandPalette: commandPaletteDemo,
    gaps: gapsDemo, boundaryKeys: boundaryKeysDemo, restoreGap: restoreGapDemo, safeAreas: safeAreasDemo, trackDrag: trackDragDemo,
    textTiming: textTimingDemo, performanceReport: performanceDemo, audioTrack: audioTrackDemo,
    format: formatDemo, overlay: overlayDemo, marker: markerDemo, symbols: trimDemo, forge: forgeDemo,
    notices: noticesDemo, compare: compareDemo, prepare: prepareDemo,
  };
  const content = demos[card.demo](el, copy, card, keyLabel);
  if (!content) return null;
  const panel = el('div', 'maw-feature-demo', ...content);
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', copy.demo);
  return panel;
}
