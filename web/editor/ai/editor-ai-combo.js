import { recordLocalAiChange } from './editor-ai-batch.js';
// Reuse the Launcher's atom planner on the local server. Only commit complete
// groups whose original and proposed timing meet again at the same boundary.
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { detachCuePanelFromTrackEdits } from '../cues/overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { MaweAiPreview } from './editor-ai-preview.js';

const currentSegments = () => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
const fields = ['id', 'start', 'end', 'text', 'items', 'start_frame', 'end_frame'];

function referencedIds(data) {
  const refs = new Set();
  const scan = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.segment_id === 'string') refs.add(value.segment_id);
    if (Array.isArray(value)) value.forEach(scan);
    else Object.values(value).forEach(scan);
  };
  for (const [key, value] of Object.entries(data)) {
    if (!['waveform', 'waveform_reapeaks', 'spectral', 'loudness'].includes(key)) scan(value);
  }
  return refs;
}

function protectedCue(cue, refs, parameters) {
  return refs.has(cue.id) || Boolean(cue.disabled || cue.inline_bold || cue.inline_color)
    || (parameters.resegment && MaweBoot.DATA.timebase?.unit === 'frames');
}

function sample(cues, parameters) {
  const data = MaweBoot.DATA;
  const refs = referencedIds(data);
  const groups = new Map();
  return cues.map(({ segment }) => {
    // Metadata stays in the editor. An equivalence class prevents the model
    // from merging across speaker, style, or other per-cue state changes.
    const metadata = Object.fromEntries(Object.entries(segment).filter(([key]) => !fields.includes(key) && key !== '_dirty'));
    const key = JSON.stringify(metadata);
    if (!groups.has(key)) groups.set(key, groups.size);
    const selected = Object.fromEntries(fields.filter(k => Object.hasOwn(segment, k)).map(k => [k, segment[k]]));
    return { ...selected, group: groups.get(key), protected: protectedCue(segment, refs, parameters) };
  });
}

function formatted(row) {
  const ranges = row.inline_bold?.ranges;
  if (!ranges?.length) return row.text;
  const letters = Array.from(row.text);
  for (const [a, b] of [...ranges].reverse()) {
    letters.splice(b, 0, '**');
    letters.splice(a, 0, '**');
  }
  return letters.join('');
}

function groupResults(cues, result) {
  const segments = result.segments;
  const groups = [];
  let i = 0, j = 0;
  const invalid = () => { throw new Error('组合结果与选区时间不符，已保留原字幕。'); };
  if (!Array.isArray(segments)) invalid();
  while (i < cues.length && j < segments.length) {
    const start = i, offset = j;
    if (cues[i].segment.start !== segments[j].start) invalid();
    while (cues[i]?.segment.end !== segments[j]?.end) {
      if (!cues[i] || !segments[j]) invalid();
      if (cues[i].segment.end < segments[j].end) {
        if (!cues[i + 1] || cues[i + 1].index !== cues[i].index + 1 || cues[i + 1].segment.start !== cues[i].segment.end) invalid();
        i++;
      } else {
        // Timed words can have a pause between them. Preserve that silence
        // when splitting a single source, but never allow overlapping output.
        if (!segments[j + 1] || segments[j + 1].start < segments[j].end) invalid();
        j++;
      }
    }
    const before = cues.slice(start, ++i);
    const after = segments.slice(offset, ++j);
    if (after.some(s => !Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || s.start >= s.end || !s.text?.trim())) invalid();
    const reasons = result.decisions.slice(start, i).map(item => item.reason);
    const blocked = reasons.includes('protected') || reasons.includes('not_processed');
    groups.push({ before, after, blocked });
  }
  if (i !== cues.length || j !== segments.length) invalid();
  return groups;
}

export async function runCombo(selection, parameters) {
  const context = MaweAiTextTasks.captureTaskContext();
  const data = MaweBoot.DATA;
  const cues = selection.map(({ id, segment, index }) => ({ id, index, segment: structuredClone(segment) }));
  const payload = { cues: sample(cues, parameters), parameters, timebase: data.timebase, gapRemove: data.gap_remove };
  const boundary = JSON.stringify([data.timebase, data.gap_remove]);
  await MaweAiTasks.begin('ai-combo', payload, '组合处理', { beforeComplete(_live, result) {
    if (!MaweAiTextTasks.taskContextCurrent(context)) return false;
    const groups = groupResults(cues, result);
    const rows = groups.map(({ before, after, blocked }, id) => {
      const source = before[0];
      const structuralChange = before.length !== after.length
        || before.some((row, index) => row.segment.end !== after[index]?.end)
        || after.some(row => row.inline_bold);
      return { id, index: source.index, start: source.segment.start, end: before.at(-1).segment.end,
        before: before.map(row => row.segment.text).join('\n'), after: after.map(formatted).join('\n'),
        structure: structuralChange && !blocked ? after.map(row => row.start + '–' + row.end + ' ms  ' + formatted(row)).join('\n') : '',
        structuralChange, screenRisk: true, checked: !blocked };
    });
    const inspect = (drafts) => {
      const valid = MaweAiTextTasks.taskContextCurrent(context) && JSON.stringify([data.timebase, data.gap_remove]) === boundary;
      const refs = valid ? referencedIds(data) : new Set();
      const segments = currentSegments();
      return drafts.map(row => {
        const { before, blocked } = groups[row.id];
        const index = segments.findIndex(s => s.id === before[0].id);
        const stale = index < 0 || before.some((cue, n) => JSON.stringify(segments[index + n]) !== JSON.stringify(cue.segment)
          || protectedCue(cue.segment, refs, parameters));
        const reason = blocked ? '受绑定、样式或时间码保护，或模型未能处理，已保留原句'
          : !valid || stale ? '工程、字幕或绑定已修改' : !row.structuralChange && row.before === row.after ? '没有变化' : '';
        return { ...row, index, reason, conflict: Boolean(reason) };
      });
    };
    const apply = async selected => {
      if (!await MaweAiTextTasks.waitForTaskApply(context)) return [];
      detachCuePanelFromTrackEdits();
      const valid = inspect(selected).filter(row => !row.conflict).sort((a, b) => b.index - a.index);
      if (!valid.length) return [];
      return MaweCommands.run('AI 组合处理', command => {
        const all = AsrEditorUtils.subtitleGroupTracks(data).flatMap(track => track.segments);
        const changes = [];
        for (const row of valid) {
          const { before, after } = groups[row.id];
          const used = new Set();
          const output = after.map(candidate => {
            const old = before.find(item => candidate.start >= item.segment.start && candidate.start < item.segment.end)?.segment;
            if (!old) throw new Error('无法核对原始字幕。');
            const next = { ...structuredClone(old), ...candidate, _dirty: true };
            next.id = used.has(old.id) ? AsrEditorUtils.uniqueStableSegmentId(all, 'combo-' + candidate.start, 'main') : old.id;
            all.push(next);
            used.add(next.id);
            return next;
          });
          changes.push({ segment: output[0], before: row.before, after: output.map(cue => cue.text).join('\n') });
          currentSegments().splice(row.index, before.length, ...output);
        }
        AsrEditorUtils.refreshSubtitleGroupViews(data);
        MaweSelection.clearSelection({ silent: true });
        command.commit({ cueList: true, waveform: 'full', preview: 'update' });
        if (command.record) recordLocalAiChange(command.record, 'AI 组合处理', AsrEditorUtils.getMainTrack(data).id, changes.reverse());
        return valid.map(row => row.id);
      });
    };
    if (!MaweAiPreview.present({ label: 'AI 组合处理', rows: inspect(rows), refresh: inspect, apply })) {
      throw new Error('无法保存 AI 建议，请先处理已有结果');
    }
    MaweAiPreview.open();
    return true;
  } });
}
