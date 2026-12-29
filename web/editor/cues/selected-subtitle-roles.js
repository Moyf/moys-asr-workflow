import { inlineBoldCrc32, validInlineBold } from '../../shared/utils/inline-bold.js';
import { validInlineColor } from '../../shared/utils/inline-color.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { commitCuePanelEdit } from './editor-cue-panel.js';
import { MaweSelection } from './editor-selection.js';

// 局部换轨不同于齿轮里的整轨交换：不改轨道设置，不按时间推断配对。
function boundPairs(main, track, bindings, mainIndices, secondaryIndices) {
  const mainById = new Map(main.map((cue) => [cue.id, cue]));
  const secondaryById = new Map(track.segments.map((cue) => [cue.id, cue]));
  const selected = new Set([
    ...mainIndices.map((i) => main[i]),
    ...secondaryIndices.map((i) => track.segments[i]),
  ]);
  const seen = new Set();
  const ambiguous = new Set();
  const candidates = [];
  for (const binding of bindings) {
    if (binding.target.track_id !== track.id) continue;
    const primary = mainById.get(binding.source.segment_id);
    const secondary = secondaryById.get(binding.target.segment_id);
    if (!primary || !secondary) continue;
    for (const cue of [primary, secondary]) {
      if (seen.has(cue)) ambiguous.add(cue);
      seen.add(cue);
    }
    if (selected.has(primary) || selected.has(secondary)) candidates.push({ binding, primary, secondary });
  }
  return candidates.filter(({ primary, secondary }) => !ambiguous.has(primary) && !ambiguous.has(secondary));
}

// 只检查迁入条目涉及的冲突。相接不是重叠；不把非连续选区之间的空档算进去。
function collisions(retained, incoming) {
  const sorted = [...incoming].sort((a, b) => a.start - b.start);
  if (sorted.some((cue, i) => !(cue.end > cue.start) || (i && cue.start < sorted[i - 1].end))) return null;
  let cursor = 0;
  const hits = new Set();
  for (const cue of [...retained].sort((a, b) => a.start - b.start)) {
    while (cursor < sorted.length && sorted[cursor].end <= cue.start) cursor++;
    if (cursor < sorted.length && sorted[cursor].start < cue.end) hits.add(cue);
  }
  return hits;
}

// v2 字幕 ID 跨轨唯一。移动字幕本身，保留说话人、样式及组 ID，组区间按成员重算。
function movedTrack(retained, overwritten, incoming) {
  return [...retained.filter(cue => !overwritten.has(cue)), ...incoming].sort((a, b) => a.start - b.start);
}

function planRoles(main, track, bindings, pairs, kind, cues) {
  const toMain = new Set(kind === 'promote' ? cues : kind === 'swap' ? pairs.map(({ secondary }) => secondary) : []);
  const toSecondary = new Set(kind === 'demote' ? cues : kind === 'swap' ? pairs.map(({ primary }) => primary) : []);
  const remainingMain = main.filter((cue) => !toSecondary.has(cue));
  const remainingSecondary = track.segments.filter((cue) => !toMain.has(cue));
  const mainHits = collisions(remainingMain, toMain);
  const secondaryHits = collisions(remainingSecondary, toSecondary);
  if (!mainHits || !secondaryHits || (kind === 'swap' && (mainHits.size || secondaryHits.size))) return null;
  const nextMain = movedTrack(remainingMain, mainHits, toMain);
  const nextSecondary = movedTrack(remainingSecondary, secondaryHits, toSecondary);
  const swapped = new Map();
  if (kind === 'swap') {
    for (const { binding, primary, secondary } of pairs) {
      swapped.set(binding, {
        ...binding,
        source: { ...binding.source, segment_id: secondary.id },
        target: { ...binding.target, segment_id: primary.id },
      });
    }
  }
  const removedMain = new Set([...mainHits, ...(kind === 'demote' ? cues : [])].map((cue) => cue.id));
  const removedSecondary = new Set([...secondaryHits, ...(kind === 'promote' ? cues : [])].map((cue) => cue.id));
  const nextBindings = bindings.filter((binding) =>
    !removedMain.has(binding.source.segment_id)
    && !removedSecondary.has(binding.target.segment_id)
  ).map((binding) => swapped.get(binding) || binding);
  return {
    main: nextMain, secondary: nextSecondary, bindings: nextBindings,
    changed: [...toMain, ...toSecondary],
    overwritten: mainHits.size + secondaryHits.size,
    detached: bindings.length - nextBindings.length,
  };
}

// Keep word times only when the combined ledger can exactly represent the new cue.
function mergeWordItems(primary, secondary, left, right) {
  if (!left || !right) {
    const cue = left ? primary : secondary;
    if (cue === primary) return primary.items;
  }
  const items = [];
  let end = primary.start;
  for (const [cue, text] of [[primary, left], [secondary, right]]) {
    if (!text) continue;
    if (!Array.isArray(cue.items) || !cue.items.length || cue.items.map((item) => item?.text ?? '').join('') !== text) return null;
    for (const [i, item] of cue.items.entries()) {
      if (!Number.isInteger(item?.start) || !Number.isInteger(item?.end)
          || item.start < end || item.end < item.start || item.end > primary.end) return null;
      items.push(i === 0 && cue === secondary && left ? { ...item, text: '\n' + item.text } : item);
      end = item.end;
    }
  }
  return items.length ? items : null;
}

function canJoinLiteralLines(left, right, joined) {
  if (!left || !right) return true;
  const utils = AsrEditorUtils;
  const shift = left.length + 1;
  for (const rule of ['double', 'both']) {
    const expected = [...utils.massMarkedRanges(left, rule), ...utils.massMarkedRanges(right, rule)
      .map((range) => ({ ...range, start: range.start + shift, end: range.end + shift }))];
    const actual = utils.massMarkedRanges(joined, rule);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return false;
    // Per-cue fade/pop/shake cannot be transferred to only one of the two lines.
    for (const text of [left, right, joined]) {
      if (utils.parseSentenceFadeMarkers(text, rule).text !== text
          || utils.parseSentencePopMarkers(text, rule).text !== text
          || utils.parseSentenceShakeMarkers(text).text !== text) return false;
    }
  }
  return true;
}

function planPairMerge(main, track, bindings, pairs) {
  const secondaries = new Map(pairs.map(({ primary, secondary }) => [primary, secondary]));
  const removedCues = new Set(secondaries.values());
  const removedBindings = new Set(pairs.map(({ binding }) => binding));
  const replacements = new Map();
  let lostWordTiming = 0;
  for (const [primary, secondary] of secondaries) {
    if (!AsrEditorUtils.canMergeSpeakerSegments([primary, secondary])) return { reason: 'speaker' };
    if (Boolean(primary.disabled) !== Boolean(secondary.disabled)) return { reason: 'visibility' };
    const left = typeof primary.text === 'string' ? primary.text : '';
    const right = typeof secondary.text === 'string' ? secondary.text : '';
    const text = [left, right].filter(Boolean).join('\n');
    if (!canJoinLiteralLines(left, right, text)) return { reason: 'format' };
    const items = mergeWordItems(primary, secondary, left, right);
    if (items?.length !== (primary.items?.length || 0) + (secondary.items?.length || 0)
        && (primary.items?.length || secondary.items?.length)) lostWordTiming++;
    const merged = { ...primary, text, items };
    // The main line remains an exact prefix. Only renew fingerprints of valid spans.
    if (text !== left && (primary.inline_bold || primary.inline_color)) {
      const crc = inlineBoldCrc32(text);
      if (validInlineBold(primary).length) merged.inline_bold = { ...primary.inline_bold, text_crc32: crc };
      if (validInlineColor(primary).length) merged.inline_color = { ...primary.inline_color, text_crc32: crc };
    }
    replacements.set(primary, merged);
  }
  return {
    main: main.map((cue) => replacements.get(cue) || cue),
    lostWordTiming,
    changed: [...replacements.values()],
    secondary: track.segments.filter(cue => !removedCues.has(cue)),
    bindings: bindings.filter((binding) => !removedBindings.has(binding)),
    overwritten: 0,
  };
}

const local = (zh, en) => MAWE_I18N.language === 'en' ? en : zh;

function selectionKey() {
  return JSON.stringify(MaweState.selection.snapshot());
}

export function appendSubtitleRoleActions(mainIndices, secondaryIndices, track, source, addSep) {
  if (!track || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
  const project = MaweBoot.DATA;
  const main = AsrEditorUtils.getMainTrack(project).segments;
  const secondary = track.segments;
  const pairs = boundPairs(main, track, project.bindings, mainIndices, secondaryIndices);
  const selected = selectionKey();
  const epoch = MaweState.getProjectDirtyEpoch();
  const current = () => project === MaweBoot.DATA && main === AsrEditorUtils.getMainTrack(project).segments
    && MaweMultiSubtitleCore.multiSubtitleVisible() && track === MaweMultiSubtitleCore.getActiveExtensionTrack()
    && secondary === track.segments && epoch === MaweState.getProjectDirtyEpoch() && selected === selectionKey();
  const stale = () => MaweHint.flashHint(local('字幕或选区已变化，请重新选择', 'Subtitles or selection changed. Select again.'), 'warning');

  function addAction(label, kind, cues = null) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'item';
    button.dataset.subtitleRole = kind;
    button.textContent = label;
    button.addEventListener('click', () => {
      MaweDom.ctxmenu.classList.remove('show');
      if (!current()) return stale();
      commitCuePanelEdit();
      if (!current()) return stale();
      const before = MaweState.segmentsFingerprint();
      const unchanged = () => current() && before === MaweState.segmentsFingerprint();
      const plan = kind === 'merge'
        ? planPairMerge(main, track, project.bindings, pairs)
        : planRoles(main, track, project.bindings, pairs, kind, cues);
      if (!plan) return MaweHint.flashHint(local('换轨后字幕会重叠，请先调整时间范围',
        'The move would overlap other cues. Adjust timing first.'), 'warning');
      if (plan.reason === 'speaker') return MaweHint.flashHint(local(
        '不同说话人的字幕不能合并，请先统一归属', 'Assign both subtitles to the same speaker before merging.'), 'warning');
      if (plan.reason) return MaweHint.flashHint(plan.reason === 'visibility'
        ? local('主副字幕的启用状态不同，请先统一后再合并', 'Turn both cues on or both off before merging.')
        : local('合并会改变行内特效或整句动效，请先调整样式标记', 'Merging would change inline effects or cue animation. Adjust the style markers first.'), 'warning');
      if (kind === 'merge') {
        const n = plan.lostWordTiming;
        const timing = n ? local('有 ' + n + ' 对无法保留原逐字时间，合并时会清除。', ' Word timing cannot be retained in ' + n + ' pair(s) and will be cleared.') : '';
        if (!window.confirm(local(
          '将 ' + pairs.length + ' 对主副字幕合为主字幕，副字幕文字另起一行。保留主字幕的时间和样式；对应副字幕会移除，其独立时间和样式不再保留。',
          'Merge ' + pairs.length + ' linked pair(s)? Secondary text goes on a new line. Primary timing and style stay. The separate secondary cues and their timing and style are removed.'
        ) + timing)) return;
      }
      const n = plan.overwritten;
      if (kind === 'promote' || kind === 'demote') {
        const warning = [];
        const isMain = kind === 'promote';
        if (n) warning.push(local(
          '将整条覆盖 ' + n + ' 条重叠的' + (isMain ? '主字幕' : '副字幕') + '（包括仅部分重叠的字幕）。',
          'This will replace ' + n + ' entire ' + (isMain ? 'primary' : 'secondary') + ' cue(s), even for partial overlaps.'
        ));
        if (plan.detached) warning.push(local('将解除 ' + plan.detached + ' 对主副字幕绑定。', 'This will remove ' + plan.detached + ' subtitle link(s).'));
        if ((n || plan.detached)
            && !window.confirm(warning.join(MAWE_I18N.language === 'en' ? ' ' : '') + local('确定继续？', ' Continue?'))) return;
      }
      if (!unchanged()) return stale();
      MaweCommands.run(label, (command) => {
        if (!unchanged()) { command.discard(); return stale(); }
        MaweSelection.clearSelection({ silent: true, commitCuePanel: false });
        MaweState.selection.mainAnchor = MaweState.selection.extensionAnchor = -1;
        AsrEditorUtils.getMainTrack(project).segments = plan.main;
        track.segments = plan.secondary;
        project.bindings = plan.bindings;
        for (const field of ['color', 'sticker']) {
          AsrEditorUtils.clearSubtitleGroupMembers(project, [], [], field);
        }
        MaweMultiSubtitleCore.syncBindingOffsets();
        for (const cue of plan.changed) cue._dirty = true;
        MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
        MaweCuePanelState.currentCuePanelKind = 'main';
        MaweCuePanelState.currentCuePanelTrackId = null;
        MawePlaybackLoop.lastActive = -1;
        const text = kind === 'promote'
          ? local('已将 ' + cues.length + ' 条副字幕转为主字幕', 'Promoted secondary cues: ' + cues.length)
          : kind === 'demote'
            ? local('已将 ' + cues.length + ' 条主字幕转为副字幕', 'Moved primary cues to secondary: ' + cues.length)
            : kind === 'merge'
            ? local('已合并 ' + pairs.length + ' 对主副字幕', 'Merged linked pairs: ' + pairs.length)
            : local('已互换 ' + pairs.length + ' 对主副字幕', 'Swapped linked pairs: ' + pairs.length);
        command.commit({ cueList: true, waveform: 'full', preview: 'update' }, { text, undo: true });
      }, { captureView: true });
    });
    MaweDom.ctxmenu.appendChild(button);
  }

  const promoting = source === 'extension';
  const cues = (promoting ? secondaryIndices.map((i) => secondary[i]) : mainIndices.map((i) => main[i])).filter(Boolean);
  if (!cues.length && !pairs.length) return;
  addSep();
  if (cues.length) {
    if (promoting) addAction(local('转为主字幕', 'Convert to primary subtitle'), 'promote', cues);
    else addAction(local('转为副字幕', 'Convert to secondary subtitle'), 'demote', cues);
  }
  if (pairs.length) {
    addAction(local('交换主副字幕', 'Swap primary and secondary subtitles'), 'swap');
    addAction(local('合并主副字幕', 'Merge primary and secondary subtitles'), 'merge');
  }
  addSep();
}
