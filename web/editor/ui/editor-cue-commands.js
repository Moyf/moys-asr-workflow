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
export function cueCommands(translate) {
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
  function edit(id, title, enabled, run, keywords = [], reason = '请先选中一条字幕') {
    commands.push({ id: 'edit.' + id, title, category: '编辑', shortcutId: id, keywords, run,
      action: true, contextual: ['merge', 'split', 'edit'].includes(id), when: () => Boolean(enabled), unavailableReason: reason });
  }
  edit('merge', '合并选中字幕', adjacent,
    () => mergeSubtitlesFromUser(indices, { kind, track, detachPanel: true }),
    ['合并字幕', '拼接字幕', 'merge subtitles', 'join'], '请选择同轨连续的两条或更多字幕');
  for (const direction of [-1, 1]) {
    const prev = direction < 0;
    edit(prev ? 'merge-prev' : 'merge-next', prev ? '合并前一条字幕' : '合并后一条字幕',
      single && track.segments[first + direction],
      () => mergeAdjacentSubtitle(direction, { kind, track, index: first }),
      prev ? ['向前合并', '合并上一条'] : ['向后合并', '合并下一条'],
      single ? (prev ? '前面没有可粘合的字幕' : '后面没有可粘合的字幕') : '请先选中一条字幕');
  }
  edit('split', '拆分字幕', single, () => {
    commitCuePanelEdit();
    if (kind === 'overlay') return openOverlaySplitModal(first, null);
    if (kind === 'extension') return openExtensionSplitModal(first, null, track);
    return openMainWaveformSplitModal(first, null);
  }, ['分割字幕', '切开', 'split']);
  edit('edit', '激活字幕编辑区', single && target?.index === first, () => focusCuePanelText(), ['编辑字幕', '改字']);
  if (MaweMediaPlayback.transportDuration() > 0) {
    edit('add', '在播放头创建主字幕', true, () => {
      const main = AsrEditorUtils.getMainTrack(project);
      const before = main.segments.length;
      addCueAtWaveformTime(MaweMediaPlayback.timelineTimeMs(), 0, 0);
      return main.segments.length > before;
    },
      ['新建字幕', '添加字幕', '插入字幕', '创建字幕']);
  }
  const hasMedia = MaweMediaPlayback.hasLoadedMedia();
  edit('preview', '跳转并播放选中字幕', ready && hasMedia, () => {
    const cue = track.segments[first];
    return MaweMediaPlayback.auditionRange(cue.start, cue.end);
  }, ['试听', '预听', 'audition'], hasMedia ? MAWE_I18N.t('ui.palette.select.cues') : MAWE_I18N.t('ui.import.media.before.auditioning'));
  edit('delete', '删除选中字幕', ready, () => {
    if (kind === 'overlay') return deleteOverlayCues(indices);
    if (kind === 'extension' && !selected('main').size) return MaweSegmentOps.deleteExtensionSegments(indices);
    return MaweSegmentOps.deleteSegments([...selected('main')], [...selected('extension')]);
  }, ['删除字幕', 'delete'], '请先选择字幕');

  if (MaweMultiSubtitleCore.multiSubtitleVisible()) {
    const secondary = MaweMultiSubtitleCore.getActiveExtensionTrack();
    const extension = [...selected('extension')];
    const index = extension[0];
    if (extension.length === 1 && secondary?.segments[index]) {
      if (MaweMultiSubtitleCore.bindingForExtensionIndex(index, secondary)) {
        edit('unbind', '解绑副字幕', true, () => unbindSelectedSubtitlePair(), ['解除绑定']);
      } else {
        edit('bind', '绑定主副字幕', true, () => selected('main').size === 1
          ? bindSelectedSubtitlePair() : beginPendingExtensionBinding(index, secondary));
      }
    }
    edit('align', '对齐副字幕时间', extension.length, () => alignSelectedExtensionSubtitleRanges(),
      ['时间对齐', '同步时间'], '请先选中至少一条副字幕');
  }
  if (kind !== 'extension' && MaweSettings.EDITOR_SETTINGS.stickersEnabled && MaweBoot.STICKERS?.length) {
    edit('sticker', '分配表情包', ready,
      () => MaweStickerPicker.openStickerPicker(indices, indices.length > 1, { overlay: kind === 'overlay' }),
      ['贴纸', 'sticker'], '请先选择字幕');
  }

  const speakerMode = project.annotation_mode === 'speaker';
  commands.push({ id: 'panel.speakers', title: '管理说话人', category: '工具面板',
    keywords: ['说话人颜色', '说话人管理', '新增说话人', '说话人改名', '合并身份', 'speaker colors', 'speaker color'],
    run: () => MaweSpeakerManager.open() });
  commands.push({ id: 'annotation.toggle', title: speakerMode ? '切换到颜色标记' : '切换到说话人分配',
    category: '编辑', keywords: ['数字键', '标注模式', 'annotation mode'],
    run: () => MaweSpeakerLabels.setAnnotationMode(speakerMode ? 'color' : 'speaker') });
  const extended = project.palette_size === 9;
  commands.push({ id: 'annotation.palette-size', title: extended ? '收起为 5 色' : '扩展为 9 色',
    category: '编辑', keywords: ['五色', '九色', '调色板大小', 'palette size'],
    run: () => MaweSpeakerLabels.setPaletteSize(extended ? 5 : 9) });
  if (MaweColorFilter.speakerFilterSelection) commands.push({ id: 'filter.clear-speaker', title: '清除说话人过滤',
    category: '编辑', run: () => MaweColorFilter.setSpeakerFilterSelection(null) });
  if (!MaweColorFilter.colorFilterSuspended()) {
    for (const color of MaweColors.COLOR_PALETTE) {
      if (!MaweColorFilter.colorFilterUsageCache.has(color.name)) continue;
      commands.push({ id: 'filter.' + color.name, title: '按颜色筛选', category: '筛选',
        detail: translate(color.label), keywords: [color.name, color.label + '色'], color: color.value,
        run: () => MaweColorFilter.setColorFilterSelection(new Set([color.name])) });
    }
  }
  if (MaweColorFilter.colorFilterSelection) commands.push({ id: 'filter.clear-color', title: '清除颜色过滤',
    category: '编辑', run: () => MaweColorFilter.setColorFilterSelection(null) });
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
    if (ready) commands.push({ ...identity, id: 'speaker.assign-' + index, title: '分配说话人', category: '编辑',
      shortcutId: speakerMode && slot >= 0 ? 'color-' + (slot + 1) : null,
      run: () => MaweSpeakerLabels.assignIdentity(refs(), speaker.id) });
    commands.push({ ...identity, id: 'speaker.filter-' + index, title: '按说话人筛选', category: '筛选',
      run: () => MaweColorFilter.setSpeakerFilterSelection(new Set([speaker.id])) });
  });
  if (!ready) return commands;
  if (speakerMode || indices.some(i => track.segments[i].speaker)) commands.push({
    id: 'speaker.clear', title: '清除说话人', category: '编辑', shortcutId: speakerMode ? 'color-0' : null,
    run: () => MaweSpeakerLabels.clearIdentity(refs()) });
  function mark(name) {
    if (kind === 'overlay') return name ? assignOverlayColor(indices, name) : clearOverlayColorOnTargets(indices);
    return MaweStickerPicker.assignTrackColor(track, indices, name);
  }
  palette.forEach((color, index) => {
    const slot = index + 1;
    if (speakerMode && project.speaker_shortcuts?.[slot]) return;
    commands.push({ id: (speakerMode ? 'speaker.create-' : 'color.mark-') + slot, category: '编辑',
      title: speakerMode ? '新建并分配说话人' : '标记颜色', action: true, shortcutId: 'color-' + slot,
      detail: slot + ' · ' + translate(color.label), keywords: [color.name, color.label + '色', '分配颜色'],
      color: color.value, run: () => mark(color.name) });
  });
  if (!speakerMode) commands.push({ id: 'color.clear', title: '清除颜色', category: '编辑',
    shortcutId: 'color-0', run: () => mark(null) });
  return commands;
}
