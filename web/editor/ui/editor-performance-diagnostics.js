const STAGE_SAMPLE_LIMIT = 180;
const FRAME_SAMPLE_LIMIT = 1200;
const stages = {
  'wave-row-layout': null,
  'wave-draw': null,
  'seek-update': null,
  'cue-list-follow': null,
};
let frameGaps = null;
let frame = 0;
let previousFrame = null;

function addSample(buffer, sample, limit) {
  buffer.samples[buffer.next] = sample;
  buffer.next = (buffer.next + 1) % limit;
}

function sampleFrame(now) {
  if (previousFrame !== null) {
    addSample(frameGaps, { duration: now - previousFrame }, FRAME_SAMPLE_LIMIT);
  }
  previousFrame = now;
  frame = requestAnimationFrame(sampleFrame);
}

function syncFrameSampling() {
  cancelAnimationFrame(frame);
  frame = 0;
  previousFrame = null;
  if (frameGaps && !document.hidden) frame = requestAnimationFrame(sampleFrame);
}

function setDiagnosticsEnabled(enabled) {
  for (const stage of Object.keys(stages)) {
    stages[stage] = enabled ? { samples: [], next: 0 } : null;
  }
  frameGaps = enabled ? { samples: [], next: 0 } : null;
  syncFrameSampling();
}

export function beginEditorSpan() {
  return frameGaps ? performance.now() : undefined;
}

export function endEditorSpan(stage, start, operations = 1) {
  const buffer = stages[stage];
  if (!buffer) return;
  const end = performance.now();
  addSample(buffer, { start, end, duration: end - start, operations }, STAGE_SAMPLE_LIMIT);
}

function durationSummary(samples) {
  const sorted = samples.map(sample => sample.duration).sort((a, b) => a - b);
  if (!sorted.length) return 'n=0';
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  return `n=${sorted.length}, p95=${p95.toFixed(1)} ms, max=${sorted.at(-1).toFixed(1)} ms`;
}

function makeReport() {
  const versionLabel = document.getElementById('editor-about-version')?.textContent.trim();
  const version = /^v?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)$/.exec(versionLabel)?.[1] ?? 'unknown';
  const waveform = MaweCoreState.waveformEditor;
  const mode = waveform?.settings.mode === 'basic' ? 'single-row' : 'multi-row';
  const cueCount = MaweBoot.DATA ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length : 0;
  const lines = [
    `MAW Editor performance diagnostics | ${version}`,
    `At copy: ${cueCount} main cues; waveform=${mode}; filmstrip=${waveform?.thumbnailController?.visible ? 'on' : 'off'}.`,
    `Last ${STAGE_SAMPLE_LIMIT} samples per stage (counts apply to retained samples).`,
    'Synchronous elapsed spans may include browser layout and nested work; do not add them.',
    'wave-draw counts full waveform Canvas draws; seek-update counts media slider updates.',
  ];
  const entries = Object.entries(stages);
  const overlaps = [];
  for (const [index, [stage, { samples }]] of entries.entries()) {
    const operations = samples.reduce((total, sample) => total + sample.operations, 0);
    lines.push(`${stage}: ${durationSummary(samples)}, operations=${operations}`);
    for (const [other, buffer] of entries.slice(index + 1)) {
      if (samples.some(a => buffer.samples.some(b => a.start < b.end && b.start < a.end))) {
        overlaps.push(`${stage} + ${other}`);
      }
    }
  }
  lines.push(`Observed stage overlap: ${overlaps.join('; ') || 'none in retained samples'}`);
  const frames = frameGaps.samples;
  lines.push(`Visible rAF gaps (up to ${FRAME_SAMPLE_LIMIT}; not CPU time or presentation latency): ${durationSummary(frames)}, >25 ms=${frames.filter(sample => sample.duration > 25).length}`);
  return lines.join('\n');
}

export function initEditorPerformanceDiagnostics() {
  const toggle = document.getElementById('editor-performance-diagnostics');
  const copy = document.getElementById('editor-performance-copy');
  const fallback = document.getElementById('editor-performance-report');
  if (!(toggle instanceof HTMLInputElement) || !(copy instanceof HTMLButtonElement)
      || !(fallback instanceof HTMLTextAreaElement)) return;
  toggle.checked = false;
  copy.disabled = true;
  toggle.addEventListener('change', () => {
    setDiagnosticsEnabled(toggle.checked);
    document[toggle.checked ? 'addEventListener' : 'removeEventListener']('visibilitychange', syncFrameSampling);
    copy.disabled = !toggle.checked;
    fallback.value = '';
    fallback.hidden = true;
  });
  copy.addEventListener('click', async () => {
    if (!frameGaps) return;
    const recording = frameGaps;
    const report = makeReport();
    try {
      await navigator.clipboard.writeText(report);
      if (frameGaps !== recording) return;
      fallback.value = '';
      fallback.hidden = true;
      MaweHint.flashHint(MAWE_I18N.t('ui.diagnostics.report.copied'));
    } catch {
      if (frameGaps !== recording) return;
      fallback.value = report;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.copy.diagnostics.select.and.copy.the.text'));
    }
  });
}
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweHint } from './editor-hint.js';
