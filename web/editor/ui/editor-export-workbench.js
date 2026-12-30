import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { canWriteWorkbenchPlan, isWorkbenchPlanCurrent, prepareEditorExportPlan, workbenchSelection, workbenchSourceRate } from '../io/editor-export-workbench-plan.js';
import { MaweExportTimeline } from '../io/editor-export-timeline.js';
import { MaweBurnVideoExport } from '../io/editor-wiring-burn-video.js';
import { WORKBENCH_FPS, workbenchFpsForSource } from '../io/export-workbench-plan.js';
import { MaweGapRemoveData } from './editor-gap-remove-data.js';

const MIME = Object.freeze({ xml: 'application/xml', srt: 'text/plain', ass: 'text/plain', json: 'application/json' });

const WORDS = {
  title: () => MAWE_I18N.t('ui.export.workbench'),
  intro: () => MAWE_I18N.t('editor.workbench.intro'),
  resolve: () => MAWE_I18N.t('editor.workbench.resolve'), subtitles: () => MAWE_I18N.t('editor.workbench.subtitles'),
  styled: () => MAWE_I18N.t('editor.workbench.styled'), video: () => MAWE_I18N.t('editor.workbench.video'),
  timeline: () => MAWE_I18N.t('editor.workbench.timeline'), source: () => MAWE_I18N.t('editor.workbench.source'),
  gap_removed: () => MAWE_I18N.t('editor.workbench.gap_removed'),
  fps: () => MAWE_I18N.t('editor.workbench.fps'), fpsUnknown: () => MAWE_I18N.t('editor.workbench.fpsUnknown'),
  fpsConfirm: () => MAWE_I18N.t('editor.workbench.fpsConfirm'),
  secondary: () => MAWE_I18N.t('editor.workbench.secondary'),
  prepare: () => MAWE_I18N.t('editor.workbench.prepare'), preparing: () => MAWE_I18N.t('editor.workbench.preparing'),
  expert: () => MAWE_I18N.t('editor.workbench.expert'), close: () => MAWE_I18N.t('ui.close'),
  files: () => MAWE_I18N.t('editor.workbench.files'), save: () => MAWE_I18N.t('editor.workbench.save'), saved: () => MAWE_I18N.t('editor.workbench.saved'),
  dispatched: () => MAWE_I18N.t('editor.workbench.dispatched'), failed: () => MAWE_I18N.t('editor.workbench.failed'),
  cancelled: () => MAWE_I18N.t('ui.cancelled'), manifest: () => MAWE_I18N.t('editor.workbench.manifest'),
  render: () => MAWE_I18N.t('editor.workbench.render'),
  empty: () => MAWE_I18N.t('editor.workbench.empty'), audio: () => MAWE_I18N.t('editor.workbench.audio'),
  noAudio: () => MAWE_I18N.t('editor.workbench.noAudio'),
  xmlAudio: () => MAWE_I18N.t('editor.workbench.xmlAudio'),
  burnAudio: () => MAWE_I18N.t('editor.workbench.burnAudio'),
  sourceTracks: () => MAWE_I18N.t('editor.workbench.sourceTracks'),
  htmlFont: () => MAWE_I18N.t('editor.workbench.htmlFont'),
  fonts: () => MAWE_I18N.t('editor.workbench.fonts'), noFonts: () => MAWE_I18N.t('editor.workbench.noFonts'),
  burnFont: () => MAWE_I18N.t('editor.workbench.burnFont'),
  usedFonts: () => MAWE_I18N.t('editor.workbench.usedFonts'),
  unknownFonts: () => MAWE_I18N.t('editor.workbench.unknownFonts'),
  unknownCoverage: () => MAWE_I18N.t('editor.workbench.unknownCoverage'),
  missingFonts: () => MAWE_I18N.t('editor.workbench.missingFonts'),
  fallbackFonts: () => MAWE_I18N.t('editor.workbench.fallbackFonts'),
  uncovered: () => MAWE_I18N.t('editor.workbench.uncovered'),
  planned: () => MAWE_I18N.t('editor.workbench.planned'),
  kept: () => MAWE_I18N.t('editor.workbench.kept'), toZero: () => MAWE_I18N.t('editor.workbench.toZero'),
  trackTypes: { main: () => MAWE_I18N.t('editor.workbench.track.main'), secondary: () => MAWE_I18N.t('editor.workbench.track.secondary'), overlay: () => MAWE_I18N.t('editor.workbench.track.overlay') },
  warnings: {
    'resolve-import': () => MAWE_I18N.t('editor.workbench.resolveImport'),
    'resolve-text-and-stickers': () => MAWE_I18N.t('editor.workbench.resolveTextAndStickers'),
    'source-link': () => MAWE_I18N.t('editor.workbench.sourceLink'),
    'xml-audio-fallback': () => MAWE_I18N.t('editor.workbench.xmlAudioFallback'),
    'xml-dimensions-fallback': () => MAWE_I18N.t('editor.workbench.xmlDimensionsFallback'),
    'xml-trimmed-cues': () => MAWE_I18N.t('editor.workbench.xmlTrimmedCues'),
    'plain-subtitles': () => MAWE_I18N.t('editor.workbench.plainSubtitles'),
    'main-empty': () => MAWE_I18N.t('editor.workbench.mainEmpty'),
    'secondary-empty': () => MAWE_I18N.t('editor.workbench.secondaryEmpty'),
    'ass-renderer': () => MAWE_I18N.t('editor.workbench.assRenderer'),
    'burn-style': () => MAWE_I18N.t('editor.workbench.burnStyle'),
    'burn-frame-quantization': () => MAWE_I18N.t('editor.workbench.burnFrameQuantization'),
  },
  errors: {
    'project-changed': () => MAWE_I18N.t('editor.workbench.projectChanged'),
    'no-cuts': () => MAWE_I18N.t('editor.workbench.noCuts'),
    'no-media-duration': () => MAWE_I18N.t('editor.workbench.noMediaDuration'),
    'no-usable-cuts': () => MAWE_I18N.t('editor.workbench.noUsableCuts'),
    'no-bound-video': () => MAWE_I18N.t('editor.workbench.noBoundVideo'),
    'unsupported-fps': () => MAWE_I18N.t('editor.workbench.unsupportedFps'),
    'select-fps': () => MAWE_I18N.t('editor.workbench.selectFps'),
    'confirm-fps': () => MAWE_I18N.t('editor.workbench.confirmFps'),
    'source-cadence-ambiguous': () => MAWE_I18N.t('editor.workbench.sourceCadenceAmbiguous'),
    'source-timecode': () => MAWE_I18N.t('editor.workbench.sourceTimecode'),
    'not-single-video': () => MAWE_I18N.t('editor.workbench.notSingleVideo'),
    'fps-mismatch': () => MAWE_I18N.t('editor.workbench.fpsMismatch'),
    'sub-frame-clip': () => MAWE_I18N.t('editor.workbench.subFrameClip'),
    'no-subtitles': () => MAWE_I18N.t('editor.workbench.noSubtitles'),
    'no-secondary': () => MAWE_I18N.t('editor.workbench.noSecondary'),
    'source-probe-unavailable': () => MAWE_I18N.t('editor.workbench.sourceProbeUnavailable'),
    'source-probe-busy': () => MAWE_I18N.t('editor.workbench.sourceProbeBusy'),
    'no-video-save-picker': () => MAWE_I18N.t('editor.workbench.noVideoSavePicker'),
    'burn-busy': () => MAWE_I18N.t('editor.workbench.burnBusy'),
  },
};

const t = key => WORDS[key]();
const element = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });

export function initExportWorkbench() {
  const trigger = document.querySelector('#export-workbench-btn');
  if (!trigger) return;

  trigger.addEventListener('click', () => {
    if (document.getElementById('export-workbench')) return;
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
    commitCuePanelEdit();

    const dialog = element('dialog');
    dialog.id = 'export-workbench';
    dialog.className = 'modal export-workbench';
    dialog.setAttribute('aria-labelledby', 'export-workbench-title');
    const header = element('header');
    const title = element('h3', t('title'));
    title.id = 'export-workbench-title';
    const close = Object.assign(element('button', t('close')), { type: 'button' });
    header.append(title, close);
    const intro = element('p', t('intro'));
    intro.className = 'hint';
    const intents = element('div');
    intents.className = 'export-workbench-intents';
    intents.setAttribute('role', 'radiogroup');
    intents.setAttribute('aria-label', t('title'));
    for (const [intent, format] of [['resolve', 'XML + SRT'], ['subtitles', 'SRT'], ['styled', 'ASS'], ['video', 'MP4']]) {
      const label = element('label');
      const input = Object.assign(element('input'), { type: 'radio', name: 'export-intent', value: intent, checked: intent === 'resolve' });
      const copy = element('span');
      copy.append(element('strong', t(intent)), element('small', format));
      label.append(input, copy);
      intents.append(label);
    }
    const controls = element('div');
    controls.className = 'export-workbench-controls';
    const timeline = Object.assign(element('select'), { name: 'export-timeline' });
    timeline.append(new Option(t('source'), 'source'), new Option(t('gap_removed'), 'gap_removed'));
    const timelineField = element('label', t('timeline'));
    timelineField.append(timeline);
    const fps = Object.assign(element('select'), { name: 'export-fps' });
    fps.append(new Option(t('fpsUnknown'), ''),
      ...WORKBENCH_FPS.map(rate => new Option(rate === '30000/1001' ? '29.97 (30000/1001)'
        : rate === '60000/1001' ? '59.94 (60000/1001)' : rate, rate)));
    fps.value = workbenchFpsForSource(workbenchSourceRate());
    const fpsField = element('label', t('fps'));
    fpsField.append(fps);
    function checkbox(key) {
      const label = element('label');
      label.className = 'export-workbench-check';
      const input = Object.assign(element('input'), { type: 'checkbox', name: key });
      label.append(input, element('span', t(key)));
      return { label, input };
    }
    const confirmFps = checkbox('fpsConfirm');
    const secondary = checkbox('secondary');
    controls.append(timelineField, fpsField, confirmFps.label, secondary.label);

    const status = element('p', t('empty'));
    status.className = 'export-workbench-status hint';
    status.setAttribute('role', 'status');
    const result = element('section');
    result.className = 'export-workbench-result';
    result.hidden = true;
    const actions = element('div');
    actions.className = 'actions';
    const expert = Object.assign(element('button', t('expert')), { type: 'button' });
    const preflight = Object.assign(element('button', t('prepare')), { type: 'button', className: 'primary' });
    actions.append(expert, preflight);
    dialog.append(header, intro, intents, controls, actions, status, result);
    document.body.append(dialog);

    let serial = 0;
    let busy = false;
    const intent = () => dialog.querySelector('input[name="export-intent"]:checked').value;
    function setStatus(text, error = false) {
      status.textContent = text;
      status.classList.toggle('error', error);
    }
    function showError(error) {
      const message = WORDS.errors[error?.message];
      setStatus(message ? message() + (error.sourceRate ? error.sourceRate + ' fps' : '')
        : MAWE_I18N.feedback(error) || t('failed'), true);
    }
    function reset() {
      serial++;
      result.hidden = true;
      result.replaceChildren();
      fpsField.hidden = intent() !== 'resolve';
      confirmFps.label.hidden = fpsField.hidden;
      secondary.label.hidden = !workbenchSelection() || !['resolve', 'subtitles'].includes(intent());
      setStatus(t('empty'));
      preflight.disabled = false;
    }
    function lock(value) {
      busy = value;
      for (const input of dialog.querySelectorAll('button, input, select')) input.disabled = value;
    }
    function showPlan(prepared) {
      const { timeline: times, audio, fonts, notes } = prepared.manifest;
      const dt = new Intl.NumberFormat(MAWE_I18N.language, { maximumFractionDigits: 3 });
      const seconds = ms => dt.format(ms / 1000) + ' s';
      function row(label, copy) {
        const el = element('div');
        el.className = 'export-workbench-row';
        el.append(element('strong', t(label)), element('span', copy));
        result.append(el);
      }
      const duration = times.sourceDurationMs == null ? '' : times.mode === 'source'
        ? seconds(times.sourceDurationMs) : seconds(times.sourceDurationMs) + ' → ' + seconds(times.outputDurationMs);
      const rate = times.frameRate && (times.frameRate.denominator === 1
        ? times.frameRate.numerator : times.frameRate.numerator + '/' + times.frameRate.denominator);
      row('timeline', [t(times.mode), duration, rate && rate + ' fps (NDF)', times.alignFirstStart && t('toZero')].filter(Boolean).join(' / '));
      if (times.mode === 'gap_removed') {
        const strip = element('div');
        strip.className = 'export-workbench-strip';
        strip.setAttribute('role', 'img');
        strip.setAttribute('aria-label', t('kept') + ': ' + times.intervals.length);
        // A bounded visual summary; the manifest retains all exact intervals.
        for (const interval of times.intervals.slice(0, 200)) {
          const range = element('i');
          range.style.left = 100 * interval.sourceStartMs / times.sourceDurationMs + '%';
          range.style.width = 100 * (interval.sourceEndMs - interval.sourceStartMs) / times.sourceDurationMs + '%';
          strip.append(range);
        }
        result.append(strip);
      }
      const audioCopy = audio.mode === 'xml-source-first' ? t('xmlAudio') : audio.mode === 'all-source-streams'
        ? t('burnAudio') + ' (' + dt.format(audio.gainDb) + ' dB)' : t('noAudio');
      const declaration = audio.mode === 'xml-source-first'
        ? ' ' + audio.declaredChannels + ' ch / ' + dt.format(audio.declaredSampleRate / 1000) + ' kHz.' : '';
      row('audio', audioCopy + declaration + (Number.isInteger(audio.knownSourceTracks) ? ' ' + t('sourceTracks') + audio.knownSourceTracks : ''));
      const fontRows = fonts.mode === 'ass-fonts' ? [
        fonts.families.length && t('usedFonts') + fonts.families.join(' / '),
        !fonts.aliasesAvailable && t('unknownFonts'),
        !fonts.coverageAvailable && t('unknownCoverage'),
        fonts.unmatchedFamilies.length && t('missingFonts') + fonts.unmatchedFamilies.join(' / '),
        [...fonts.nameReplacements, ...fonts.glyphFallbacks].length
          && t('fallbackFonts') + [...fonts.nameReplacements, ...fonts.glyphFallbacks].map(({ from, to }) => from + ' → ' + to).join(' / '),
        fonts.unresolved.length && t('uncovered'),
      ].filter(Boolean).join(' ') : fonts.mode === 'html-canvas' ? t('htmlFont')
        : fonts.mode === 'server-burn-style' ? t('burnFont') : t('noFonts');
      row('fonts', fontRows);
      const warnings = element('ul');
      warnings.className = 'export-workbench-notes';
      for (const note of notes) warnings.append(element('li', WORDS.warnings[note]()));
      result.append(warnings, element('strong', t('files')));

      const names = rows => rows.map(track => [WORDS.trackTypes[track.role](), track.name]
        .filter(Boolean).join(': ')).join(' / ');
      async function save(output, button) {
        if (busy) return;
        if (!isWorkbenchPlanCurrent(prepared)) { reset(); showError({ message: 'project-changed' }); return; }
        if (output.format === 'mp4') {
          dialog.close();
          if (!MaweBurnVideoExport.openWorkbenchRequest({
            button: trigger, request: prepared.burnRequest, htmlUpload: prepared.burnHtmlUpload, suggestedName: output.filename,
            gapRemoved: times.mode === 'gap_removed', gainDb: audio.gainDb,
            isCurrent: () => isWorkbenchPlanCurrent(prepared),
          })) {
            dialog.showModal();
            showError({ message: 'burn-busy' });
          }
          return;
        }
        lock(true);
        try {
          const format = output.format;
          const { status: savedStatus } = await MaweExportTimeline.downloadFile(output.content,
            output.filename, MIME[format], { desc: format.toUpperCase(), types: { [MIME[format]]: ['.' + format] } },
            { detailed: true, beforeWrite: () => canWriteWorkbenchPlan(prepared) });
          if (savedStatus === 'stale') { reset(); showError({ message: 'project-changed' }); return; }
          setStatus(t(savedStatus) + '：' + output.filename, savedStatus === 'failed');
          if (['saved', 'dispatched'].includes(savedStatus)) button.textContent = t(savedStatus);
        } catch (error) {
          showError(error);
        } finally { lock(false); }
      }
      for (const output of prepared.outputs) {
        const line = element('div');
        line.className = 'export-workbench-output';
        const info = element('span');
        info.append(element('span', output.filename));
        const tracks = names(output.tracks);
        if (tracks) info.append(element('small', tracks));
        const button = Object.assign(element('button', t(output.format === 'mp4' ? 'render' : 'save')), { type: 'button' });
        button.dataset.output = output.key;
        button.addEventListener('click', () => { void save(output, button); });
        line.append(info, button);
        result.append(line);
      }
      const manifest = Object.assign(element('button', t('manifest')), { type: 'button' });
      manifest.dataset.output = 'manifest';
      manifest.addEventListener('click', () => { void save({
        filename: prepared.basename + '_export-plan.json', format: 'json',
        content: JSON.stringify(prepared.manifest, null, 2) + '\n',
      }, manifest); });
      const help = element('p', t('planned'));
      help.className = 'hint';
      result.append(manifest, help);
      setStatus('');
      result.hidden = false;
    }

    preflight.addEventListener('click', async () => {
      reset();
      const ticket = serial;
      preflight.disabled = true;
      setStatus(t('preparing'));
      try {
        const prepared = await prepareEditorExportPlan({ intent: intent(), mode: timeline.value,
          fps: fps.value, confirmFps: confirmFps.input.checked,
          includeSecondary: !secondary.label.hidden && secondary.input.checked });
        if (ticket !== serial || !dialog.open) return;
        showPlan(prepared);
      } catch (error) {
        if (ticket === serial && dialog.open) showError(error);
      } finally {
        if (ticket === serial) preflight.disabled = false;
      }
    });
    timeline.querySelector('option[value="gap_removed"]').disabled = !MaweGapRemoveData.getRemovedGapRanges().length;
    dialog.addEventListener('change', reset);
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => { if (!dialog.open) dialog.remove(); });
    close.addEventListener('click', () => dialog.close());
    expert.addEventListener('click', () => {
      dialog.close();
      // The toolbar menu closes on outside clicks; open it after this dialog's
      // click has finished bubbling through the document.
      window.requestAnimationFrame(() => {
        const target = document.getElementById('extra-export-btn');
        target?.focus();
        target?.click();
      });
    });
    reset();
    dialog.showModal();
  });
}
