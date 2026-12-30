import { MaweBoot } from '../boot/editor-boot.js';
import { hotwords, projectWords } from './editor-hotwords.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { detachCuePanelFromTrackEdits } from '../cues/overlay-track.js';
import { MaweAssManagerWiring } from '../styles/editor-wiring-ass-manager.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { clearSpeechRange, speechRange, wireSpeechRange } from '../media/waveform/speech-range.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { hasAiReview } from './editor-ai-review.js';
import { aiLibrary } from './editor-ai-library.js';

const field = id => document.getElementById('speech-range-' + id);
const track = overlay => overlay ? AsrEditorUtils.getOverlayTrack(MaweBoot.DATA) : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
const overlaps = (a, b) => a.start < b.end && a.end > b.start;
const occupied = (row, overlay) => (track(overlay)?.segments || []).filter(segment => overlaps(row, segment));

function presentTranscription(context, range, overlay, result) {
  if (!MaweAiTextTasks.taskContextCurrent(context)) return false;
  const label = overlay ? MAWE_I18N.t('ui.ai.lab.range.overlay') : MAWE_I18N.t('ui.ai.lab.range.main');
  const segments = (result.segments || []).filter(s => Number.isInteger(s.start) && Number.isInteger(s.end)
    && s.end > s.start && s.start >= range.startMs && s.end <= range.endMs && typeof s.text === 'string');
  const rows = segments.map(({ start, end, text }, index) => ({
    id: 'asr-' + index, index, start, end, before: '', after: text, editable: true, checked: true,
  }));
  const refresh = drafts => drafts.map(row => {
    const current = MaweAiTextTasks.taskContextCurrent(context);
    const collisions = current ? occupied(row, overlay) : [];
    const reason = !current ? '工程或媒体已切换'
      : collisions.length ? '目标轨已有字幕，保留原文'
      : !row.after.trim() ? '字幕不能为空' : '';
    return { ...row, conflict: Boolean(reason), reason, draftInvalid: current && !collisions.length && !row.after.trim(),
      before: collisions.map(s => s.text).join('\n') };
  });
  const apply = async selected => {
    if (!await MaweAiTextTasks.waitForTaskApply(context)) return [];
    detachCuePanelFromTrackEdits();
    const valid = refresh(selected).filter(row => !row.conflict).sort((a, b) => a.start - b.start);
    if (!valid.length) return [];
    return MaweCommands.run(label, command => {
      const target = overlay ? AsrEditorUtils.ensureOverlayTrack(MaweBoot.DATA) : track(false);
      if (overlay) {
        target.enabled = true;
        MaweAssManagerWiring?.initializeProjectStyles?.();
      }
      const all = AsrEditorUtils.subtitleGroupTracks(MaweBoot.DATA).flatMap(t => t.segments);
      const done = [];
      for (const row of valid) {
        if (target.segments.some(s => overlaps(row, s))) continue;
        const original = segments[row.index];
        const cue = {
          id: AsrEditorUtils.uniqueStableSegmentId(all, 'asr-' + row.start, overlay ? 'overlay' : 'main'),
          start: row.start, end: row.end, text: row.after, _dirty: true,
          items: row.after === original.text && Array.isArray(original.items) ? original.items : [],
        };
        const before = target.segments.findIndex(s => s.start > row.start);
        const index = before < 0 ? target.segments.length : before;
        target.segments.splice(index, 0, cue);
        AsrEditorUtils.shiftGroupReferenceIndices(target.segments, index, 1);
        all.push(cue);
        done.push(row.id);
      }
      target._dirty = true;
      MaweSelection.clearSelection({ silent: true });
      command.commit({ cueList: true, waveform: 'full' });
      clearSpeechRange();
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.lab.range.inserted', done.length), 'success');
      return done;
    });
  };
  if (!MaweAiPreview.present({ label, rows: refresh(rows), refresh, apply })) throw new Error('无法保存转写建议，请先处理已有结果');
  MaweAiPreview.open();
  return true;
}

export function wireEditorSpeechRange() {
  const dialog = /** @type {HTMLDialogElement} */ (field('dialog'));
  if (!dialog) return;
  wireSpeechRange();
  const startField = /** @type {HTMLInputElement} */ (field('start'));
  const endField = /** @type {HTMLInputElement} */ (field('end'));
  const modelField = /** @type {HTMLSelectElement} */ (field('model'));
  const submitField = /** @type {HTMLButtonElement} */ (field('submit'));
  const trackField = /** @type {HTMLSelectElement} */ (field('track'));
  const termsField = /** @type {HTMLTextAreaElement} */ (field('terms'));
  let context = null;
  let models = [];
  let lastUsed = null;
  const range = () => ({ startMs: Math.round(startField.valueAsNumber * 1000), endMs: Math.round(endField.valueAsNumber * 1000) });
  const duration = () => Math.round(MaweCoreState.waveformEditor?.durationMs || MaweCoreState.player?.duration * 1000);
  const collisionCount = overlay => {
    const { startMs, endMs } = range();
    return occupied({ start: startMs, end: endMs }, overlay).length;
  };
  const sync = () => {
    const model = models[modelField.selectedIndex];
    submitField.disabled = !model;
    field('terms-field').hidden = !model?.hotwords;
    const overlap = collisionCount(trackField.value === 'overlay');
    field('overlaps').textContent = overlap ? '此轨有 ' + overlap + ' 条字幕与选区重叠。仅可写入空白处，原字幕会保留。'
      : MAWE_I18N.t('ui.ai.lab.range.review');
    const note = !model ? '' : model.local ? MAWE_I18N.t('ui.ai.lab.range.local')
      : MAWE_I18N.t('ui.ai.lab.range.sent');
    field('note').textContent = [note, MAWE_I18N.language === 'zh' && model?.note].filter(Boolean).join(' ');
    field('status').textContent = '';
  };
  const open = async () => {
    const selection = speechRange();
    if (!selection) return;
    const current = MaweAiTextTasks.captureTaskContext();
    if (!current.sourceMediaId || current.localMedia || !MaweBoot.SERVER_CONFIG?.requestToken) {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.lab.range.bind'), 'invalid');
      return;
    }
    if (MaweAiTasks.active || MaweAiPreview.hasPending() || hasAiReview()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.lab.range.busy'), 'invalid');
      return;
    }
    context = current;
    field('import').textContent = (MaweBoot.DATA.hotword_scope ? MAWE_I18N.t('ui.ai.topic.fill') : MAWE_I18N.t('ui.ai.personal.import'));
    field('group').hidden = true;
    field('group').replaceChildren();
    startField.value = (selection.startMs / 1000).toFixed(3);
    endField.value = (selection.endMs / 1000).toFixed(3);
    trackField.value = collisionCount(false) && !collisionCount(true) ? 'overlay' : 'main';
    modelField.replaceChildren();
    sync();
    dialog.showModal();
    field('status').textContent = MAWE_I18N.t('ui.ai.lab.range.loading');
    try {
      const response = await MaweHost.server.fetch('/api/ai/asr-models', { cache: 'no-store' });
      const body = await response.json();
      if (current !== context || !dialog.open) return;
      if (!response.ok || !body.ok || !body.models?.length) throw new Error();
      models = body.models;
      models.forEach((model, i) => {
        const option = new Option(model.label, String(i));
        option.dataset.aiPreviewContent = '';
        modelField.add(option);
      });
      const index = lastUsed && models.findIndex(model => model.providerId === lastUsed.providerId && model.modelId === lastUsed.modelId);
      modelField.selectedIndex = index != null && index >= 0 ? index : Math.max(0, models.findIndex(model => model.preferred));
      sync();
    } catch {
      if (current === context) field('status').textContent = MAWE_I18N.t('ui.ai.lab.range.unavailable');
    }
  };
  field('transcribe').addEventListener('click', open);
  field('import').onclick = async () => {
    const current = context;
    try {
      const { text } = await aiLibrary('get_hotwords');
      if (!dialog.open || context !== current || field('terms-field').hidden) return;
      const linked = MaweBoot.DATA.hotword_scope;
      if (!text && !linked) throw new Error('请先在小墨的全局热词中保存常用词。');
      const group = /** @type {HTMLSelectElement} */ (field('group'));
      const first = group.hidden, previousGroup = group.value;
      const words = linked ? hotwords.effective(text, projectWords())
        : hotwords.selection(text, group, MAWE_I18N.t('ui.ai.personal.all'), MAWE_I18N.t('ui.ai.personal.ungrouped'));
      if (!linked && ((first && !group.hidden) || previousGroup !== group.value)) {
        field('status').textContent = MAWE_I18N.t('ui.ai.personal.choose');
        group.focus();
        return;
      }
      if (!words.length) throw new Error('当前工程没有生效热词。');
      const merged = [...new Set([...termsField.value.split('\n').map(s => s.trim()).filter(Boolean), ...words])].join('\n');
      if (merged.length > termsField.maxLength) throw new Error('热词最多 4096 字。');
      termsField.value = merged;
      sync();
      termsField.focus();
    } catch (error) {
      if (context === current) field('status').textContent = MAWE_I18N.feedback(error);
    }
  };
  field('cancel').addEventListener('click', () => dialog.close());
  for (const id of ['start', 'end', 'model', 'track']) field(id).addEventListener('input', sync);
  field('form').addEventListener('submit', async event => {
    event.preventDefault();
    const binding = context;
    const model = models[modelField.selectedIndex];
    const selected = range();
    if (!model || !MaweAiTextTasks.taskContextCurrent(binding)) {
      field('status').textContent = MAWE_I18N.t('ui.the.project.or.media.changed');
      return;
    }
    if (!(selected.startMs >= 0 && selected.startMs < selected.endMs && selected.endMs <= duration())) {
      field('status').textContent = MAWE_I18N.t('ui.ai.lab.range.invalid');
      return;
    }
    lastUsed = model;
    const overlay = trackField.value === 'overlay';
    const payload = { ...selected, providerId: model.providerId, modelId: model.modelId,
      hotwords: model.hotwords ? termsField.value.trim() : '', confirmed: true,
      bindingGeneration: binding.bindingGeneration, sourceMediaId: binding.sourceMediaId };
    dialog.close();
    try {
      await MaweAiTasks.begin('asr-range', payload, '临时转写', {
        beforeComplete: (_active, result) => presentTranscription(binding, selected, overlay, result),
      });
    } catch (error) { MaweHint.flashHint(error.message || '选区转写失败', 'invalid'); }
  });
  MaweState.observeProjectLoad(() => {
    context = lastUsed = null;
    if (dialog.open) dialog.close();
    termsField.value = '';
    clearSpeechRange();
  });
}
