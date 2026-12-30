import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweSpeakerManager } from '../styles/editor-speaker-manager.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweColorFilter } from '../cues/editor-color-filter.js';
import { MaweStickerPicker } from '../cues/editor-sticker-picker.js';
import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { bindSelectedSubtitlePair, unbindSelectedSubtitlePair, beginPendingExtensionBinding,
  alignSelectedExtensionSubtitleRanges } from '../cues/editor-binding-align.js';
import { addCueAtWaveformTime } from '../cues/editor-add-cue.js';
import { commitCuePanelEdit, focusCuePanelText, getCurrentCuePanelTarget } from '../cues/editor-cue-panel.js';
import { mergeAdjacentSubtitle, mergeSubtitlesFromUser } from '../cues/editor-merge-adjacent.js';
import { openMainWaveformSplitModal, openExtensionSplitModal, openOverlaySplitModal } from '../cues/editor-split-core.js';
import { getOverlayTrack, deleteOverlayCues, assignOverlayColor, clearOverlayColorOnTargets } from '../cues/overlay-track.js';

// Resolve the active side of a bound selection each time, including immediately before execution.
export function cueCommands() {
  const project = MaweBoot.DATA;
  if (MaweState.projectLoadPending) return [];
  const target = getCurrentCuePanelTarget();
  const selected = kind => MaweState.selection.indices(kind);
  const kind = target?.kind || ['overlay', 'extension', 'main'].find(k => selected(k).size) || 'main';
  const track = target?.track || (kind === 'overlay' ? getOverlayTrack() : kind === 'extension'
    ? MaweMultiSubtitleCore.getActiveExtensionTrack() : AsrEditorUtils.getMainTrack(project));
  const indices = [...selected(kind)].sort((a, b) => a - b);
  const ready = indices.length && indices.every(i => track?.segments[i]);
  const single = ready && indices.length === 1;
  const first = indices[0];
  const adjacent = ready && indices.length > 1 && indices.at(-1) - first === indices.length - 1;
  const commands = [];
  function edit(id, title, enabled, run, keywords = [], reason = 'ui.palette.select.one') {
    commands.push({ id: 'edit.' + id, title, category: 'ui.edit', shortcutId: id, keywords, run,
      action: true, contextual: ['merge', 'split', 'edit'].includes(id), when: () => Boolean(enabled), unavailableReason: reason });
  }
  edit('merge', 'ui.merge.selected.subtitles', adjacent,
    () => mergeSubtitlesFromUser(indices, { kind, track, detachPanel: true }),
    ['合并字幕', '拼接字幕', 'merge subtitles', 'join'], 'ui.palette.select.contiguous');
  for (const direction of [-1, 1]) {
    const prev = direction < 0;
    edit(prev ? 'merge-prev' : 'merge-next', prev ? 'ui.merge.previous.subtitle' : 'ui.merge.next.subtitle',
      single && track.segments[first + direction],
      () => mergeAdjacentSubtitle(direction, { kind, track, index: first }),
      prev ? ['向前合并', '合并上一条'] : ['向后合并', '合并下一条'],
      single ? (prev ? 'ui.palette.no.previous' : 'ui.palette.no.next') : 'ui.palette.select.one');
  }
  edit('split', 'ui.split.subtitle', single, () => {
    commitCuePanelEdit();
    if (kind === 'overlay') return openOverlaySplitModal(first, null);
    if (kind === 'extension') return openExtensionSplitModal(first, null, track);
    return openMainWaveformSplitModal(first, null);
  }, ['分割字幕', '切开', 'split']);
  edit('edit', 'ui.focus.subtitle.editor', single && target?.index === first, () => focusCuePanelText(), ['编辑字幕', '改字']);
  if (MaweMediaPlayback.transportDuration() > 0) {
    edit('add', 'ui.palette.add.at.playhead', true, () => {
      const main = AsrEditorUtils.getMainTrack(project);
      const before = main.segments.length;
      addCueAtWaveformTime(MaweMediaPlayback.timelineTimeMs(), 0, 0);
      return main.segments.length > before;
    },
      ['新建字幕', '添加字幕', '插入字幕', '创建字幕']);
  }
  const hasMedia = MaweMediaPlayback.hasLoadedMedia();
  edit('preview', 'ui.seek.to.and.play.selected.subtitle', ready && hasMedia, () => {
    const cue = track.segments[first];
    return MaweMediaPlayback.auditionRange(cue.start, cue.end);
  }, ['试听', '预听', 'audition'], hasMedia ? 'ui.palette.select.cues' : 'ui.import.media.before.auditioning');
  edit('delete', 'ui.delete.selected.subtitles', ready, () => {
    if (kind === 'overlay') return deleteOverlayCues(indices);
    if (kind === 'extension' && !selected('main').size) return MaweSegmentOps.deleteExtensionSegments(indices);
    return MaweSegmentOps.deleteSegments([...selected('main')], [...selected('extension')]);
  }, ['删除字幕', 'delete'], 'ui.palette.select.cues');

  if (MaweMultiSubtitleCore.multiSubtitleVisible()) {
    const secondary = MaweMultiSubtitleCore.getActiveExtensionTrack();
    const extension = [...selected('extension')];
    const index = extension[0];
    if (extension.length === 1 && secondary?.segments[index]) {
      if (MaweMultiSubtitleCore.bindingForExtensionIndex(index, secondary)) {
        edit('unbind', 'ui.unbind.secondary.subtitle', true, () => unbindSelectedSubtitlePair(), ['解除绑定']);
      } else {
        edit('bind', 'ui.bind.main.and.secondary.subtitles', true, () => selected('main').size === 1
          ? bindSelectedSubtitlePair() : beginPendingExtensionBinding(index, secondary));
      }
    }
    edit('align', 'ui.align.secondary.subtitle.timing', extension.length, () => alignSelectedExtensionSubtitleRanges(),
      ['时间对齐', '同步时间'], 'ui.select.at.least.one.secondary.subtitle.first');
  }
  if (kind !== 'extension' && MaweSettings.EDITOR_SETTINGS.stickersEnabled && MaweBoot.STICKERS?.length) {
    edit('sticker', 'ui.assign.sticker', ready,
      () => MaweStickerPicker.openStickerPicker(indices, indices.length > 1, { overlay: kind === 'overlay' }),
      ['贴纸', 'sticker'], 'ui.palette.select.cues');
  }

  const speakerMode = project.annotation_mode === 'speaker';
  commands.push({ id: 'panel.speakers', title: 'ui.manage.speakers', category: 'ui.tool.panels',
    keywords: ['说话人颜色', '说话人管理', '新增说话人', '说话人改名', '合并身份', 'speaker colors', 'speaker color'],
    run: () => MaweSpeakerManager.open() });
  commands.push({ id: 'annotation.toggle', title: speakerMode ? 'ui.palette.mode.color' : 'ui.palette.mode.speaker',
    category: 'ui.edit', keywords: ['数字键', '标注模式', 'annotation mode'],
    run: () => MaweSpeakerLabels.setAnnotationMode(speakerMode ? 'color' : 'speaker') });
  const extended = project.palette_size === 9;
  commands.push({ id: 'annotation.palette-size', title: extended ? 'ui.palette.collapse' : 'ui.expand.to.9.colors',
    category: 'ui.edit', keywords: ['五色', '九色', '调色板大小', 'palette size'],
    run: () => MaweSpeakerLabels.setPaletteSize(extended ? 5 : 9) });
  if (MaweColorFilter.speakerFilterSelection) commands.push({ id: 'filter.clear-speaker', title: 'ui.clear.speaker.filter',
    category: 'ui.edit', run: () => MaweColorFilter.setSpeakerFilterSelection(null) });
  if (!MaweColorFilter.colorFilterSuspended()) {
    for (const color of MaweColors.COLOR_PALETTE) {
      if (!MaweColorFilter.colorFilterUsageCache.has(color.name)) continue;
      commands.push({ id: 'filter.' + color.name, title: 'ui.filter.by.color', category: 'ui.filter',
        detail: MaweColors.colorLabel(color.name), keywords: [color.name, color.label + '色'], color: color.value,
        run: () => MaweColorFilter.setColorFilterSelection(new Set([color.name])) });
    }
  }
  if (MaweColorFilter.colorFilterSelection) commands.push({ id: 'filter.clear-color', title: 'ui.clear.color.filter',
    category: 'ui.edit', run: () => MaweColorFilter.setColorFilterSelection(null) });
  const refs = () => indices.map(index => ({ track_id: track.id, segment_id: track.segments[index].id }));
  const people = project.speakers || [];
  const palette = MaweColors.ACTIVE_COLOR_PALETTE;
  const names = new Set();
  const repeated = new Set();
  for (const { name } of people) {
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  people.forEach((speaker, index) => {
    const slot = palette.findIndex((_, i) => project.speaker_shortcuts?.[i + 1] === speaker.id);
    const name = speaker.name || MAWE_I18N.t('ui.unnamed.speaker');
    const identity = { subject: speaker, color: speaker.color, keywords: [speaker.id],
      detail: repeated.has(speaker.name) || !speaker.name ? name + '（' + speaker.id + '）' : name };
    if (ready) commands.push({ ...identity, id: 'speaker.assign-' + index, title: 'ui.assign.speaker', category: 'ui.edit',
      shortcutId: speakerMode && slot >= 0 ? 'color-' + (slot + 1) : null,
      run: () => MaweSpeakerLabels.assignIdentity(refs(), speaker.id) });
    commands.push({ ...identity, id: 'speaker.filter-' + index, title: 'ui.filter.by.speaker', category: 'ui.filter',
      run: () => MaweColorFilter.setSpeakerFilterSelection(new Set([speaker.id])) });
  });
  if (!ready) return commands;
  if (speakerMode || indices.some(i => track.segments[i].speaker)) commands.push({
    id: 'speaker.clear', title: 'ui.clear.speaker', category: 'ui.edit', shortcutId: speakerMode ? 'color-0' : null,
    run: () => MaweSpeakerLabels.clearIdentity(refs()) });
  function mark(name) {
    if (kind === 'overlay') return name ? assignOverlayColor(indices, name) : clearOverlayColorOnTargets(indices);
    return MaweStickerPicker.assignTrackColor(track, indices, name);
  }
  palette.forEach((color, index) => {
    const slot = index + 1;
    if (speakerMode && project.speaker_shortcuts?.[slot]) return;
    commands.push({ id: (speakerMode ? 'speaker.create-' : 'color.mark-') + slot, category: 'ui.edit',
      title: speakerMode ? 'ui.palette.create.speaker' : 'ui.mark.color', action: true, shortcutId: 'color-' + slot,
      detail: slot + ' · ' + MaweColors.colorLabel(color.name), keywords: [color.name, color.label + '色', '分配颜色'],
      color: color.value, run: () => mark(color.name) });
  });
  if (!speakerMode) commands.push({ id: 'color.clear', title: 'ui.clear.color', category: 'ui.edit',
    shortcutId: 'color-0', run: () => mark(null) });
  return commands;
}
