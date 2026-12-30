import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweNinja } from '../ui/editor-ninja.js';
import { MaweInlineEdit } from './editor-inline-edit.js';
import { splitVariantLabel } from './editor-shortcuts.js';
import { MaweSelection } from './editor-selection.js';
import { getOverlayTrack } from './overlay-track.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { fmtShort, rememberTemporaryVisibleSplitCues } from './editor-cue-elements.js';
import { captureCueListVisualAnchor } from './editor-cue-list-anchor.js';
import { commitCuePanelEdit, setCuePanelTarget } from './editor-cue-panel.js';
import { caretCharFromPoint, finishEdit } from './editor-inline-edit.js';
import { projectTimebase, syncSegmentTimebase } from './editor-timeline.js';
import { syncTimelineGroupRanges } from './editor-text-cleanup.js';
import { clearSelection, selectOnly, selectOnlyExtension } from './editor-selection.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 拆分核心：拆分点计算、字词时间码回退与拆分会话状态。
// 由 split-cluster codemod 自 editor.js 拆出。
// 拆分核心：拆分点计算、字词时间码回退与拆分会话状态。
// 由 split-cluster codemod 自 editor.js 拆出。

  // === 拆分 ===
let pendingLinkedSplit = null;
const SPLIT_ALIGNMENT_DRIFT_WARN_MS = 500;



const splitStyleVisiblePrefixes = new WeakMap();

  // Match the existing ASS parser's delimiter widths, boundaries and feature gates.
  // Positions always refer to the source text, never to newly inserted display markers.
function splitStyleTokens(text, settings = {}) {
  if (settings.assMode !== true || settings.assSpecialSymbolRule === 'none') return [];
  const rule = settings.assSpecialSymbolRule;
  const widths = rule === 'none' ? [] : rule === 'double' ? [2] : [1, 2];
  /** @type {Array<[string, boolean]>} */
  const kinds = [
    ['*', ['single', 'double', 'both'].includes(settings.assEmphasisSyntax)],
    ['_', settings.assUnderlineEnabled !== false],
    ['~', settings.assStrikeEnabled !== false],
    ['-', settings.assSmallTextEnabled !== false],
    ['+', settings.assLargeTextEnabled !== false],
    ['//', settings.assItalicEnabled !== false],
    ['%%', settings.assCommentEnabled !== false],
  ];
  const tokens = [];
  for (const [symbol, enabled] of kinds) {
    if (!enabled) continue;
    // 斜体 // 与弱化 %% 是固定双符号：不随单双规则变化，也不接受单符号。
    const fixedDouble = symbol === '//' || symbol === '%%';
    for (const width of fixedDouble ? [2] : widths) {
      const marker = fixedDouble ? symbol : symbol.repeat(width);
      const wordMarker = ['_', '-', '+'].includes(marker[0]);
      let cursor = 0;
      while (cursor < text.length) {
        if (!text.startsWith(marker, cursor)
            || text[cursor - 1] === marker[0] || text[cursor + width] === marker[0]
            || (wordMarker && /[a-z0-9]/iu.test(text[cursor - 1] || ''))) {
          cursor += 1;
          continue;
        }
        let end = text.indexOf(marker, cursor + width);
        while (end >= 0 && (text[end - 1] === marker[0] || text[end + width] === marker[0])) {
          end = text.indexOf(marker, end + width);
        }
        if (end <= cursor + width
            || (wordMarker && (/[a-z0-9]/iu.test(text[end + width] || '')
              || text.slice(cursor + width, end).includes('\n')))) {
          cursor += width;
          continue;
        }
        const pair = { start: cursor, end, marker, width };
        tokens.push({ ...pair, position: cursor, opening: true },
          { ...pair, position: end, opening: false });
        cursor = end + width;
      }
    }
  }
  // The fade parser also understands fades nested inside complete sentence shells.
  const faded = AsrEditorUtils.parseSentenceFadeMarkers(text, rule);
  if (faded.fadeIn || faded.fadeOut) {
    let start = 0, end = text.length;
    const shells = ['!!', '++', '--', '**', '__', '~~', '//', '%%'];
    while (start < end) {
      const body = text.slice(start, end);
      const shell = shells.find((marker) => body.length > marker.length * 2
        && body.startsWith(marker) && body.endsWith(marker)
        && (marker === '!!' || !body.slice(marker.length, -marker.length).includes(marker)));
      if (shell) { start += shell.length; end -= shell.length; continue; }
      const single = rule === 'both' || rule === 'single';
      const left = body.startsWith('>>') ? 2 : single && body.startsWith('>') ? 1 : 0;
      const right = body.endsWith('<<') ? 2 : single && body.endsWith('<') ? 1 : 0;
      if (left) tokens.push({ position: start, width: left, fade: true });
      if (right) tokens.push({ position: end - right, width: right, fade: true });
      break;
    }
  }
  if (tokens.length) {
    const hidden = new Uint8Array(text.length);
    for (const token of tokens) hidden.fill(1, token.position, token.position + token.width);
    const prefix = new Uint32Array(text.length + 1);
    for (let index = 0; index < text.length; index++) prefix[index + 1] = prefix[index] + (hidden[index] ? 0 : 1);
    splitStyleVisiblePrefixes.set(tokens, prefix);
  }
  return tokens;
}

function alignSplitItems(text, items, tokens, segment = null) {
  const itemText = items.map((item) => String(item?.text || '')).join('');
  const segmentStart = Number(segment?.start);
  const segmentEnd = Number(segment?.end);
  let previousEnd = -Infinity;
  const timedSuffix = itemText && itemText !== text && text.endsWith(itemText)
    && Number.isFinite(segmentStart) && Number.isFinite(segmentEnd)
    && items.every((item) => {
      if (item?.start == null || item?.end == null) return false;
      const start = Number(item?.start);
      const end = Number(item?.end);
      const valid = Number.isFinite(start) && Number.isFinite(end)
        && start >= segmentStart && end <= segmentEnd && end > start && start >= previousEnd;
      previousEnd = end;
      return valid;
    });
  // 渐进拆分的右段保留完整文本，却只保留后缀 items；绝对时间码仍在段内。
  // 这种可从保存后的段/词数据重建的结构必须从右对齐，避免重复词抢占前缀位置。
  const aligned = AsrEditorUtils.alignItemsToText(text, items, { fromEnd: timedSuffix });
  if (!tokens.length || aligned.every((record, index) => record || !items[index]?.text)) return aligned;
  const positions = [];
  for (let index = 0; index < text.length; index++) {
    if (splitVisibleLength(text, index, index + 1, tokens)) positions.push(index);
  }
  const visible = positions.map((index) => text[index]).join('');
  const itemTexts = items.map((item) => String(item?.text || ''));
  let recovered;
  if (visible === itemTexts.join('')) {
    // Complete speech coverage is unambiguous even for repeated words: O(text + items).
    let cursor = 0;
    recovered = items.map((item, index) => {
      const itemText = itemTexts[index];
      const textStart = cursor;
      cursor += itemText.length;
      return itemText ? { item, itemText, textStart, textEnd: cursor } : null;
    });
  } else {
    // Recovery is optional and runs on the input path. Keep its extra DP work below
    // the general aligner's budget; oversized/ambiguous inputs retain the old fallback.
    if (items.length * (visible.length + 2) > 50_000) return aligned;
    recovered = AsrEditorUtils.alignItemsToText(visible, items);
  }
  const previous = [], next = [];
  let anchor = null;
  for (let index = 0; index < aligned.length; index++) {
    previous[index] = anchor;
    if (aligned[index]) anchor = aligned[index];
  }
  anchor = null;
  for (let index = aligned.length - 1; index >= 0; index--) {
    next[index] = anchor;
    if (aligned[index]) anchor = aligned[index];
  }
  // Keep existing raw anchors authoritative when recovering a missing speech item.
  return aligned.map((record, index) => {
    const candidate = recovered[index];
    if (record || !candidate) return record;
    const textStart = positions[candidate.textStart];
    const textEnd = positions[candidate.textEnd - 1] + 1;
    if ((previous[index] && textStart < previous[index].textEnd)
        || (next[index] && textEnd > next[index].textStart)) return null;
    return { ...candidate, textStart, textEnd, visibleAlignment: true };
  });
}

function splitStyleDisplayPlan(tokens) {
  const groups = new Map();
  for (const token of tokens.filter((token) => token.opening)) {
    const key = token.marker[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(token);
  }
  const pairs = [], edits = new Map();
  // Single/double markers of the same style have boolean semantics in the ASS
  // parser. Coalesce overlapping ranges: emitting their adjacent closures would
  // create an unrecognised triple marker and expose syntax as literal text.
  for (const group of groups.values()) {
    group.sort((a, b) => a.start - b.start || b.end - a.end);
    let component = [], last = null;
    const flush = () => {
      if (!component.length) return;
      const first = component[0];
      pairs.push({ ...first, end: last.end });
      if (component.length > 1) {
        for (const pair of component) {
          edits.set(pair.start, { width: pair.width, text: '' });
          edits.set(pair.end, { width: pair.width, text: '' });
        }
        edits.set(first.start, { width: first.width, text: first.marker });
        edits.set(last.end, { width: last.width, text: first.marker });
      }
    };
    for (const pair of group) {
      if (last && pair.start >= last.end) { flush(); component = []; last = null; }
      component.push(pair);
      if (!last || pair.end > last.end) last = pair;
    }
    flush();
  }
  for (const token of tokens.filter((token) => token.fade)) {
    edits.set(token.position, { width: token.width, text: '' });
  }
  return { pairs, edits };
}

function splitVisibleLength(text, start, end, tokens) {
  const prefix = splitStyleVisiblePrefixes.get(tokens);
  const from = Math.max(0, Math.min(text.length, start));
  const to = Math.max(from, Math.min(text.length, end));
  return prefix ? prefix[to] - prefix[from] : to - from;
}

export function splitStyledTextParts(text, parts, settings = {}) {
  if (!parts) return null;
  const tokens = splitStyleTokens(text, settings);
  if (!tokens.length) return parts;
  let offset = parts.offset;
  // Never bisect a marker. A marker without any body on its side follows its pair.
  for (let pass = 0; pass < tokens.length; pass++) {
    const before = offset;
    for (const token of tokens) {
      if (token.fade) continue;
      if ((offset > token.position && offset < token.position + token.width)
          || (token.opening && offset === token.position + token.width)
          || (!token.opening && offset === token.position)) {
        offset = token.opening ? token.position : token.position + token.width;
      }
    }
    if (before === offset) break;
  }
  const display = splitStyleDisplayPlan(tokens);
  const crossing = display.pairs.filter((token) => token.position + token.width < offset && token.end > offset)
    .sort((a, b) => a.start - b.start);
  const fadeTokens = tokens.filter((token) => token.fade);
  const displaySlice = (start, end) => {
    let value = '';
    for (let index = start; index < end;) {
      const edit = display.edits.get(index);
      if (edit) { value += edit.text; index += edit.width; }
      else { value += text[index]; index += 1; }
    }
    return value;
  };
  // The caller already trimmed this source offset (and may preserve word-mode
  // connectors). Render that same source slice before inserting style closures.
  const sameOffset = offset === parts.offset;
  let left = !display.edits.size && sameOffset ? parts.left
    : displaySlice(0, sameOffset ? parts.left.length : offset);
  let right = !display.edits.size && sameOffset ? parts.right
    : displaySlice(sameOffset ? text.length - parts.right.length : offset, text.length);
  if (!sameOffset) {
    left = AsrEditorUtils.applySplitEdgeTrim(left, 'end');
    right = AsrEditorUtils.applySplitEdgeTrim(right, 'start');
  }
  const content = (start, end) => text.slice(start, end).split('').filter(
    (_, index) => splitVisibleLength(text, index + start, index + start + 1, tokens) > 0,
  ).join('');
  if (!AsrEditorUtils.applySplitEdgeTrim(content(0, offset), 'end')
      || !AsrEditorUtils.applySplitEdgeTrim(content(offset, text.length), 'start')) return null;
  const leftClosures = [...crossing].reverse().map((token) => token.marker).join('');
  const rightClosures = crossing.map((token) => token.marker).join('');
  left += leftClosures;
  right = rightClosures + right;
  // items 层同步需要知道 styled 在两侧端点追加了什么：左 = crossing 闭符号
  // （原文嵌套逆序）[+ fade 收口]；右 = [fade 起手 +] crossing 开符号。
  // displayEdits 只指「同符号重叠合并渲染」类编辑（text 为替换 marker）；
  // fade 剥除类编辑（text 为空串）不算——它们由下方 fade 重包统一还原。
  const coalescedEdits = [...display.edits.values()].some((edit) => edit.text !== '');
  if (fadeTokens.length) {
    left = `>>${left}<<`;
    right = `>>${right}<<`;
    return { left, right, offset, leftClosures: `${leftClosures}<<`, rightClosures: `>>${rightClosures}`, displayEdits: coalescedEdits };
  }
  return { left, right, offset, leftClosures, rightClosures, displayEdits: coalescedEdits };
}

function currentSplitStyleSettings() {
  return typeof MaweSettings === 'undefined' ? {} : MaweSettings.EDITOR_SETTINGS;
}

export function splitTimeForTextOffset(segment, offset) {
  const timing = splitItemsAtChar(segment, offset);
  if (Number.isFinite(timing.splitMs)) return timing.splitMs;
  const text = String(segment?.text || '');
  const safeOffset = Math.max(0, Math.min(text.length, Number(offset) || 0));
  return Number(segment?.start)
    + ((Number(segment?.end) - Number(segment?.start)) * safeOffset) / Math.max(1, text.length);
}



export function shouldUseMainSplitTimestamps(segment) {
  return MaweSettings.EDITOR_SETTINGS.splitUseWordTimestamps
    && AsrEditorUtils.hasUsableSplitTimestamps(segment);
}



let splitTimestampWarning = null;

function clearSplitTimestampWarning() {
  if (splitTimestampWarning?.isConnected) MaweHint.dismissHintCard(splitTimestampWarning, { animate: false });
  splitTimestampWarning = null;
}

export function notifyMainSplitTimestampFallback(segment) {
  if (!MaweSettings.EDITOR_SETTINGS.splitUseWordTimestamps
      || AsrEditorUtils.hasUsableSplitTimestamps(segment)) return;
  const message = MAWE_I18N.t('ui.automatically.split.the.main.subtitle.using.timecodes.is.enabled');
  clearSplitTimestampWarning();
  splitTimestampWarning = MaweHint.flashHint(message, 'warning');
}



export function splitOffsetNearTime(segment, timeMs, splitMode) {
  const legalOffsets = AsrEditorUtils.subtitleSplitOffsets(segment?.text || '', splitMode);
  if (!legalOffsets.length) return null;
  const timestampOffset = AsrEditorUtils.hasUsableSplitTimestamps(segment)
    ? AsrEditorUtils.splitCharOffsetAtTime(segment, timeMs)
    : null;
  if (Number.isInteger(timestampOffset)) {
    return legalOffsets.reduce((best, candidate) => (
      Math.abs(candidate - timestampOffset) < Math.abs(best - timestampOffset) ? candidate : best
    ), legalOffsets[0]);
  }
  return AsrEditorUtils.nearestSubtitleSplitOffset(
    segment.text, timeMs, segment.start, segment.end, splitMode,
  );
}



export function splitOffsetNearTextPosition(text, offset, splitMode) {
  const legalOffsets = AsrEditorUtils.subtitleSplitOffsets(text || '', splitMode);
  if (!legalOffsets.length) return null;
  const requested = Math.max(0, Math.min(String(text || '').length, Math.round(Number(offset) || 0)));
  return legalOffsets.reduce((best, candidate) => (
    Math.abs(candidate - requested) < Math.abs(best - requested) ? candidate : best
  ), legalOffsets[0]);
}



export function cleanSplitItems(items, side) {
  const source = Array.isArray(items) ? items : [];
  return source
    .map((item) => ({ ...item, text: String(item?.text || '') }))
    .map((item, index, list) => ({
      ...item,
      text: side === 'left' && index === list.length - 1
        ? AsrEditorUtils.applySplitEdgeTrim(item.text, 'end')
        : side === 'right' && index === 0
          ? AsrEditorUtils.applySplitEdgeTrim(item.text, 'start')
          : item.text,
    }))
    .filter((item) => item.text && Number.isFinite(item.start)
      && Number.isFinite(item.end) && item.end > item.start);
}


  // items 层符号补位已上移共享 utils（appendMassMarkersToLastItem /
  // prependMassMarkersToFirstItem），拆分补齐与各转换出口共用同一实现。

export function forceSplitCutForSegments(segments, requestedCutMs) {
  const ranges = (Array.isArray(segments) ? segments : [segments])
    .map((segment) => ({
      start: Number(segment?.start),
      end: Number(segment?.end),
    }))
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end));
  if (!ranges.length || ranges.some((range) => range.end - range.start < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2)) {
    return null;
  }
  const lower = Math.max(...ranges.map((range) => range.start + MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS));
  const upper = Math.min(...ranges.map((range) => range.end - MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS));
  if (lower > upper) return null;
  const requested = Number(requestedCutMs);
  const cut = Number.isFinite(requested) ? Math.round(requested) : lower;
  return Math.min(upper, Math.max(lower, cut));
}



export function forcedSplitRetryHint(explicitOnly = false) {
    // 拆分快捷键仅在非编辑态生效；内联编辑态仍以设置中的 Enter 操作为准。
    const modal = MaweDom.multiSubtitleSplitModal?.classList.contains('show');
    const editing = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
    const splitKey = modal ? 'B' : editing
      ? MaweDisplaySettings.splitKeyLabel()
      : splitVariantLabel('b');
    const template = !splitKey
      ? MAWE_I18N.t('ui.the.current.cut.would.leave.one.side.shorter.than.3')
      : modal
        ? MAWE_I18N.t('ui.the.current.cut.would.leave.one.side.shorter.than')
        : explicitOnly || editing
        ? MAWE_I18N.t('ui.the.current.cut.would.leave.one.side.shorter.than.2')
        : MAWE_I18N.t('ui.the.current.cut.would.leave.one.side.shorter.than');
    return template.replaceAll('{splitKey}', splitKey);
  }



export function armForcedSplit(state) {
  if (!state) return false;
  if (!Number.isFinite(state.forceCutMs)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
    return false;
  }
  if (state.forceSplitArmed) return true;
  state.forceSplitArmed = true;
  MaweHint.flashHint(forcedSplitRetryHint(), 'warning');
  return false;
}



export function splitItemsAtChar(
  segment,
  cursorChar,
  requestedCutMs = null,
  { preserveCutMs = false, forceCut = false } = {},
) {
  const text = String(segment?.text || '');
  const safeOffset = Math.max(0, Math.min(text.length, Math.round(Number(cursorChar) || 0)));
  const segmentStart = Number(segment?.start);
  const segmentEnd = Number(segment?.end);
  const safeSegmentStart = Number.isFinite(segmentStart) ? segmentStart : 0;
  const safeSegmentEnd = Number.isFinite(segmentEnd) && segmentEnd >= safeSegmentStart
    ? segmentEnd : safeSegmentStart;
  const items = Array.isArray(segment?.items) ? segment.items : [];
  const hasItems = items.some((item) => String(item?.text || ''));

  // 用原文对齐 item 文本：顺序保持的最优匹配，处理 item 不包含词间空格的
  // 常见工程格式。个别词被人工改写（如「傲」→「Alt(noir)」）时只跳过该词、
  // 其余词仍落回真实位置。旧实现一处失配就把全部对齐作废、退回顺序长度
  // 映射，会让切点随插入文本的长度漂移到错误的词边界（字拆对、时拆错的
  // 根因）。
  const styleTokens = splitStyleTokens(text, currentSplitStyleSettings());
  const alignmentRecords = alignSplitItems(text, items, styleTokens, segment);
  const records = alignmentRecords.filter(Boolean);
  // 失配词（人工替换/删改遗留）没有可靠的文本位置，但顺序保持对齐给出了
  // 它在词序上最近的两个对齐锚点：两锚点之间的文字空位就是它的替换区。
  // 归属侧结合空位与刀点的相对位置决定（见下方落边处），不能只比较时间——
  // 否则刀点左侧替换词的语音可能整体落在「甲词尾切点」之后而被错分到右段。
  const unalignedPlacements = [];
  alignmentRecords.forEach((record, index) => {
    if (record || !String(items[index]?.text || '')) return;
    let prevAligned = null;
    let nextAligned = null;
    for (let k = index - 1; k >= 0 && !prevAligned; k--) prevAligned = alignmentRecords[k];
    for (let k = index + 1; k < alignmentRecords.length && !nextAligned; k++) nextAligned = alignmentRecords[k];
    unalignedPlacements.push({ item: items[index], prevAligned, nextAligned });
  });
  const nonEmptyItemCount = items.filter((item) => String(item?.text || '')).length;

  const timeRangeFor = (item) => {
    const rawStart = Number(item?.start);
    const rawEnd = Number(item?.end);
    const start = Math.max(
      safeSegmentStart,
      Number.isFinite(rawStart) ? rawStart : safeSegmentStart,
    );
    const end = Math.min(
      safeSegmentEnd,
      Number.isFinite(rawEnd) ? rawEnd : safeSegmentEnd,
    );
    if (end > start) return { start, end };
    // item 时间完全落在段范围之外（上游工程的病态时间码）：钳制后区间
    // 倒置。丢弃会让词文本从 items 里消失，这里压到越界最近一侧的
    // 最小可表达区间，保留词数据；分配循环仍按文本对齐决定归属侧。
    return Number.isFinite(rawStart) && rawStart >= safeSegmentEnd
      ? { start: Math.max(safeSegmentStart, safeSegmentEnd - 1), end: safeSegmentEnd }
      : { start: safeSegmentStart, end: Math.min(safeSegmentEnd, safeSegmentStart + 1) };
  };
  const visibleFraction = (start, cut, end) => splitVisibleLength(text, start, cut, styleTokens)
    / Math.max(1, splitVisibleLength(text, start, end, styleTokens));
  const previous = [...records].reverse().find((record) => record.textEnd <= safeOffset);
  const next = records.find((record) => record.textStart >= safeOffset);
  const inside = records.find((record) => (
    safeOffset > record.textStart && safeOffset < record.textEnd
  ));
  // requestedCutMs 缺省（null/undefined）表示「没有显式刀点」，
  // 不能让 Number(null) === 0 被当成有效时间 0。
  const requested = requestedCutMs == null ? NaN : Number(requestedCutMs);
  let splitMs = Number.isFinite(requested) ? Math.round(requested) : null;
  // 切点两侧相邻 item 的实际时间区间；else 分支填充，供下方非对称边界使用。
  let previousRange = null;
  let nextRange = null;

  if (inside) {
    const range = timeRangeFor(inside.item);
    const fraction = visibleFraction(inside.textStart, safeOffset, inside.textEnd);
    const interpolated = Math.round(range.start + (range.end - range.start) * fraction);
    if (!preserveCutMs || !Number.isFinite(splitMs)
        || (!forceCut && (splitMs < range.start || splitMs > range.end))) {
      splitMs = interpolated;
    }
  } else {
    if (!records.length && Number.isFinite(splitMs)) {
      splitMs = Math.round(splitMs);
    }
    // 文字切点在 item 边界或词间空白时，吸附到相邻 item 的真实边界：
    // 优先跟随左侧词尾，这会把“模型”后的手工切点从 26526 吸附到
    // “模型”的 end 26680，避免左字幕范围先于完整 item 结束。
    // （连续 item 上两侧相等；有静音空隙时由下方非对称边界接管。）
    previousRange = previous ? timeRangeFor(previous.item) : null;
    nextRange = next ? timeRangeFor(next.item) : null;
    if (records.length && (!preserveCutMs || !Number.isFinite(splitMs))) {
      splitMs = previousRange?.end ?? nextRange?.start ?? null;
    }
  }

  if (!Number.isFinite(splitMs) && !records.length) {
    // 全部词都与文本失配：没有对齐锚点可吸附。按文字偏移占比映射到词序，
    // 取对应词的起点作切点——比按段时长线性插值更贴近词边界，也避免
    // 切点退到段首导致光标入口拒拆。
    const timedRanges = items.map((item) => timeRangeFor(item)).filter((range) => range.end > range.start);
    if (timedRanges.length >= 2) {
      const position = Math.min(
        timedRanges.length - 1,
        Math.max(1, Math.round((safeOffset / Math.max(1, text.length)) * timedRanges.length)),
      );
      splitMs = timedRanges[position].start;
    }
  }
  if (!Number.isFinite(splitMs)) {
    const ratio = visibleFraction(0, safeOffset, text.length);
    splitMs = Math.round(safeSegmentStart + (safeSegmentEnd - safeSegmentStart) * ratio);
  }
  splitMs = Math.max(safeSegmentStart, Math.min(safeSegmentEnd, Math.round(splitMs)));

  // 非对称拆分边界：切点两词之间存在真实静音空隙（如本地 ASR 的
  // “型、”6160-6480 与下一词 6720 起）时，左段停在自家最后一个词的
  // end，右段从自家第一个词的 start 开始，保留真实空隙，而不是把一侧
  // 硬拉过静音。仅在两侧候选都有效且严格正序（timeRangeFor 对病态时间
  // 的钳制可能倒挂）时启用；缺词或缺时间码时落回单一共享切点。
  let leftEndMs = splitMs;
  let rightStartMs = splitMs;
  const prevEdgeMs = previousRange?.end ?? null;
  const nextEdgeMs = nextRange?.start ?? null;
  if (Number.isFinite(prevEdgeMs) && Number.isFinite(nextEdgeMs)
      && nextEdgeMs - prevEdgeMs > 0) {
    leftEndMs = prevEdgeMs;
    rightStartMs = nextEdgeMs;
  }

  let leftItems = [];
  let rightItems = [];
  for (const record of records) {
    const range = timeRangeFor(record.item);
    if (range.end <= range.start) continue;
    const { itemText, textStart, textEnd } = record;
    if (inside === record) {
      const localOffset = Math.max(0, Math.min(itemText.length, record.visibleAlignment
        ? splitVisibleLength(text, textStart, safeOffset, styleTokens) : safeOffset - textStart));
      const leftText = itemText.slice(0, localOffset);
      const rightText = itemText.slice(localOffset);
      const itemSplitMs = preserveCutMs
        && (forceCut || (splitMs >= range.start && splitMs <= range.end))
        ? splitMs
        : Math.round(range.start + (range.end - range.start)
          * visibleFraction(textStart, safeOffset, textEnd));
      if (leftText && rightText && itemSplitMs > range.start && itemSplitMs < range.end) {
        leftItems.push({ ...record.item, text: leftText, start: range.start, end: itemSplitMs });
        rightItems.push({ ...record.item, text: rightText, start: itemSplitMs, end: range.end });
      } else if (leftText && rightText) {
        // 取整后不足以给两侧各留出一个毫秒时，保留完整 item 到更接近
        // 光标的一侧，避免为了制造 0 长 item 而丢失词文本。
        const keepLeft = splitMs >= range.end || localOffset >= itemText.length / 2;
        if (keepLeft) {
          leftItems.push({ ...record.item, text: itemText, start: range.start, end: range.end });
        } else {
          rightItems.push({ ...record.item, text: itemText, start: range.start, end: range.end });
        }
      } else if (leftText && itemSplitMs > range.start) {
        leftItems.push({ ...record.item, text: leftText, start: range.start, end: itemSplitMs });
      } else if (rightText && range.end > itemSplitMs) {
        rightItems.push({ ...record.item, text: rightText, start: itemSplitMs, end: range.end });
      }
      continue;
    }
    if (textEnd <= safeOffset) {
      const end = Math.min(range.end, leftEndMs);
      if (end > range.start) leftItems.push({ ...record.item, start: range.start, end });
    } else if (textStart >= safeOffset) {
      const start = Math.max(range.start, rightStartMs);
      if (range.end > start) rightItems.push({ ...record.item, start, end: range.end });
    } else if (splitMs >= range.start && splitMs <= range.end) {
      // 跨切点却未命中 inside 的 record 理论上不存在，防御性保留：
      // 异常对齐时也不得让 item 穿过字幕边界。
      const end = Math.min(range.end, leftEndMs);
      if (end > range.start) leftItems.push({ ...record.item, start: range.start, end });
    }
  }
  // 失配词落边：优先按替换区（相邻对齐锚点之间的文字空位）与刀点的相对
  // 位置定侧——空位整体在刀点左侧归左、右侧归右；刀点落在空位内部时，按
  // 空位文字占比在两锚点时间区间内插值出局部切点，再按时间就近落边（此
  // 即「替换词在刀点右侧」的 A2 场景）。单侧没有锚点（头部/尾部遗留词）
  // 时 side 为空，退回全局 splitMs 的时间比较。定侧后两侧边界扩到包住
  // 本侧失配词（否则先于 nextEdge 的失配词会先于段起点，保存时被时间码
  // 兜底二次改写），再钳进最终边界；之后统一做相邻重叠压缩。
  if (unalignedPlacements.length) {
    const unalignedRanges = unalignedPlacements.map(({ item, prevAligned, nextAligned }) => {
      const range = timeRangeFor(item);
      let side = null;
      if (nextAligned && safeOffset >= nextAligned.textStart) side = 'left';
      else if (prevAligned && safeOffset <= prevAligned.textEnd) side = 'right';
      else if (prevAligned && nextAligned) {
        const from = timeRangeFor(prevAligned.item).end;
        const to = timeRangeFor(nextAligned.item).start;
        if (to > from) {
          const fraction = Math.min(1, Math.max(0, (safeOffset - prevAligned.textEnd)
            / Math.max(1, nextAligned.textStart - prevAligned.textEnd)));
          const holeCutMs = from + (to - from) * fraction;
          side = range.end <= holeCutMs ? 'left'
            : range.start >= holeCutMs ? 'right'
            : holeCutMs - range.start < range.end - holeCutMs ? 'left' : 'right';
        }
      }
      return { ...item, start: range.start, end: range.end, side };
    });
    const placed = AsrEditorUtils.placeUnalignedSplitItems(
      leftItems,
      rightItems,
      unalignedRanges,
      splitMs,
      { leftEndMs, rightStartMs },
    );
    leftItems = placed.leftItems;
    rightItems = placed.rightItems;
    if (placed.bounds) {
      leftEndMs = placed.bounds.leftEndMs;
      rightStartMs = placed.bounds.rightStartMs;
    }
  }
  // 病态时间码被钳制到段尾/段头时，可能与相邻 item 挤占同一毫秒槽。
  // 从后往前把前一项的 end 压到后一项的 start，保证 items 递增不重叠；
  // 压到 0 长度的极端病态保留原样，交由保存前的校验暴露问题。
  for (const items of [leftItems, rightItems]) {
    for (let i = items.length - 1; i > 0; i--) {
      if (items[i - 1].end > items[i].start && items[i - 1].start < items[i].start) {
        items[i - 1].end = items[i].start;
      }
    }
  }
  return {
    leftItems,
    rightItems,
    splitMs,
    leftEndMs,
    rightStartMs,
    hasItems,
    alignment: {
      total: nonEmptyItemCount,
      aligned: records.length,
      broken: records.length < nonEmptyItemCount,
    },
  };
}



  // Modal and caret splits share segment inheritance. Timing/text decisions
  // stay with their callers; metadata and group references must not vary by UI path.
function createSplitSegments(segment, {
  idBase, headIndex, leftText, rightText, leftEnd, rightStart, leftItems, rightItems,
}) {
  const usedSegments = AsrEditorUtils.subtitleGroupTracks(MaweBoot.DATA).flatMap(track => track.segments);
  const left = {
    ...AsrEditorUtils.cloneJsonValue(segment),
    id: segment.id,
    end: leftEnd,
    text: leftText,
    items: leftItems.length ? leftItems : null,
    _dirty: true,
  };
  const right = {
    ...AsrEditorUtils.cloneJsonValue(segment),
    id: AsrEditorUtils.uniqueStableSegmentId([...usedSegments, left], `${idBase}-b`, 'segment'),
    start: rightStart,
    text: rightText,
    items: rightItems.length ? rightItems : null,
    _dirty: true,
  };
  // Both halves inherit independent cue positioning (no shared nested pos).
  if (segment.assOverride) {
    left.assOverride = AsrEditorUtils.normalizeAssOverride(segment.assOverride);
    right.assOverride = AsrEditorUtils.normalizeAssOverride(segment.assOverride);
  }
  if (segment.assStyle) {
    left.assStyle = JSON.parse(JSON.stringify(segment.assStyle));
    right.assStyle = JSON.parse(JSON.stringify(segment.assStyle));
  }
  return { left, right };
}


  // A split inserts one array entry. Keep group references in that track's
  // coordinate system, including linked splits whose two indices differ.
export function replaceSegmentWithSplit(segments, index, { left, right }) {
  segments.splice(index, 1, left, right);
}


  /** @param {{preserveCutMs?: boolean, forceCut?: boolean, duplicateText?: boolean, splitTextMode?: string, headIndex?: number}} [options] */
export function buildSplitPair(
  segment,
  offset,
  cutMs,
  idBase,
  includeItems = true,
  splitMode = null,
  options = {},
) {
  const { preserveCutMs = false, forceCut = false, duplicateText = false, splitTextMode = null, headIndex } = options;
  const text = String(segment?.text || '');
  const mode = AsrEditorUtils.MULTI_SUBTITLE_SPLIT_MODES.has(splitMode)
    ? splitMode : AsrEditorUtils.detectSubtitleSplitMode(text);
  const safeOffset = Math.max(0, Math.min(text.length, Math.round(Number(offset) || 0)));
  const duplicateOutputText = duplicateText || splitTextMode === 'duplicate';
  let parts = duplicateOutputText
    ? (text ? { left: text, right: text, offset: safeOffset } : null)
    : AsrEditorUtils.splitSubtitleText(text, safeOffset, mode);
  let styledClosures = null;
  if (!duplicateOutputText) {
    parts = splitStyledTextParts(text, parts, currentSplitStyleSettings());
    // styled 的返回值携带两端点闭符号串（leftClosures/rightClosures），供
    // items 层同步——它对文本层的追加必须同样落到边界 item 上。
    styledClosures = parts;
  }
  if (!parts) return null;
  // splitStyledTextParts 只做刀点吸附（不切碎符号）；跨刀点断对的文本补齐
  // 由 completeSplitMassPairs 兜底（复验失败回退字面），items 同步在下方。
  // 渐进拆分同样按原始两段补齐：左段成为带完整符号对的独立句；右段的补齐
  // 结果不采用——它保留整句原文（自带开符号，含被拆走的前缀）。
  const massCompletion = !duplicateOutputText
    ? AsrEditorUtils.completeSplitMassPairs(
      parts.left, parts.right, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    ) : null;
  if (massCompletion) {
    parts.left = massCompletion.left;
    parts.right = massCompletion.right;
  }
  if (splitTextMode === 'progressive') parts.right = text;
  // items 层追加符号 = styled 端点闭符号 + 补齐符号，顺序与最终两侧文本的
  // 字符顺序一致（左：styled 闭符号在前、补齐在后；右：补齐在前、styled 在前）。
  // 仅当拆分前 items 拼接 === segment.text（符号与文字同层的守恒形态）时才
  // 落到 items——item 文本不含符号的 visible 形态（符号只在句文本层）保持
  // 纯文字切片，closure 留在句文本层，避免产出 `甲****乙` 一类的混合拼接。
  // 另要求无 display edits（同符号重叠合并渲染）：合并渲染与逐字 items 切片
  // 天然不一致，此时 items 保持原切片原样（文字守恒由渲染等价保证）。
  const itemsFollowText = Array.isArray(segment?.items)
    && segment.items.map((item) => String(item?.text || '')).join('') === text
    && !styledClosures?.displayEdits;
  const styledLeftAppend = itemsFollowText ? (styledClosures?.leftClosures || '') : '';
  const styledRightPrepend = itemsFollowText ? (styledClosures?.rightClosures || '') : '';
  const leftAppend = `${styledLeftAppend}${itemsFollowText ? (massCompletion?.leftAppend || '') : ''}`;
  // 渐进拆分的右段是整句原文，边界 item 不再补任何符号（补齐只属于左段）。
  const rightPrepend = splitTextMode === 'progressive' ? ''
    : `${itemsFollowText ? (massCompletion?.rightPrepend || '') : ''}${styledRightPrepend}`;
  const itemParts = splitItemsAtChar(
    includeItems ? segment : { ...segment, items: [] },
    parts.offset,
    cutMs,
    { preserveCutMs, forceCut },
  );
  // 复制原文后，原有逐词时间码无法再与两侧文本一一对应；清空 items，
  // 避免把只属于一半文本的时间码带到重复文本上。
  const leftItems = duplicateOutputText
    ? [] : AsrEditorUtils.appendMassMarkersToLastItem(cleanSplitItems(itemParts.leftItems, 'left'), leftAppend);
  const rightItems = duplicateOutputText
    ? [] : AsrEditorUtils.prependMassMarkersToFirstItem(cleanSplitItems(itemParts.rightItems, 'right'), rightPrepend);
  const splitMs = Number.isFinite(itemParts.splitMs) ? itemParts.splitMs : Math.round(cutMs);
  // 普通拆分保留词间静音；渐进/复制拆分用同一 splitMs 贴合边界，
  // 避免逐字跳出时闪空。right items 仍用原媒体绝对毫秒，不随段界移动。
  const keepSplitContiguous = duplicateOutputText || splitTextMode === 'progressive';
  const leftEnd = keepSplitContiguous
    ? splitMs : Number.isFinite(itemParts.leftEndMs) ? itemParts.leftEndMs : splitMs;
  const rightStart = keepSplitContiguous
    ? splitMs : Number.isFinite(itemParts.rightStartMs) ? itemParts.rightStartMs : splitMs;
  const segmentStart = Number(segment?.start);
  const segmentEnd = Number(segment?.end);
  if (!Number.isFinite(splitMs)
      || !Number.isFinite(segmentStart)
      || !Number.isFinite(segmentEnd)
      || segmentEnd - segmentStart < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2
      || leftEnd - segmentStart < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
      || segmentEnd - rightStart < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
      || rightStart < leftEnd) return null;
  const { left, right } = createSplitSegments(segment, {
    idBase, headIndex, leftText: parts.left, rightText: parts.right, leftEnd, rightStart, leftItems, rightItems,
  });
  return {
    left,
    right,
    parts,
    splitMs,
    alignment: {
      ...(itemParts.alignment || { total: 0, aligned: 0, broken: false }),
      driftMs: AsrEditorUtils.splitAlignmentDriftMs(itemParts.leftEndMs, itemParts.rightStartMs, cutMs),
    },
  };
}



export function linkedSplitState(mainIndex, initial = {}) {
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex];
  const binding = MaweMultiSubtitleCore.bindingForMainIndex(mainIndex);
  const track = binding ? MaweMultiSubtitleCore.getExtensionTrack(binding.target?.track_id) : null;
  const extension = binding ? MaweMultiSubtitleCore.extensionSegmentById(binding.target?.segment_id, track) : null;
  if (!main || !binding || !track || !extension) return null;
  // 联动拆分要求主副两侧在共同切点的两边各保留最小时长。副字幕总时长不足、
  // 或两段重叠区间放不下合法切点时，不再直接拒绝：弹窗内会走「只拆主字幕并
  // 解除绑定」的降级路径（仅在主字幕自身可拆时启用）；只有主字幕总时长不足
  // （降级也无从谈起）才提前给出原因。
  const linkedMinSpanMs = MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2;
  if (main.end - main.start < linkedMinSpanMs) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.main.subtitle.is.shorter.than.200ms.so.a'), 'warning');
    return null;
  }
  const mainMode = MaweMultiSubtitleCore.getMainSubtitleSplitMode(main);
  const extensionMode = MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(track, extension);
  const hasMainWordTimestamps = AsrEditorUtils.hasUsableSplitTimestamps(main);
  const initialTime = Number.isFinite(initial.timeMs)
    ? initial.timeMs
    : splitTimeForTextOffset(main, initial.mainOffset ?? Math.floor(String(main.text || '').length / 2));
  const useMainWordTimestamps = shouldUseMainSplitTimestamps(main);
  // 关闭自动时间码拆分后，波形入口传入的时间仍是绝对切点；没有波形指针时，
  // 有可用时间码就把初始断点定位到最近的字词边界，但之后仍允许用户自由调整。
  const fixedCutMs = !useMainWordTimestamps && Number.isFinite(initial.timeMs)
    ? Math.round(initial.timeMs) : null;
  // 字幕列表传入的是用户实际指向的文字位置；即使工程有字词时间码，
  // 也不能再用时间反推一次文字位置，否则「就是｜这颗」可能漂移成「就是这｜颗」。
  // 没有列表文字位置时（例如波形/播放头入口）才按时间寻找最近合法断点。
  const hasInitialTextPosition = Number.isFinite(initial.mainOffset);
  const initialMainOffset = hasInitialTextPosition
    ? splitOffsetNearTextPositionForModal(main.text, initial.mainOffset, mainMode)
    : splitOffsetNearTimeForModal(main, initialTime, mainMode);
  const initialMainCutMs = fixedCutMs ?? (hasMainWordTimestamps
    ? splitTimeForTextOffset(main, initialMainOffset)
    : splitCutTime(main, initialMainOffset, false));
  const initialOffset = AsrEditorUtils.nearestSubtitleSplitOffset(
    extension.text, initialMainCutMs, extension.start, extension.end, extensionMode,
  ) ?? splitOffsetNearTimeForModal(extension, initialMainCutMs, extensionMode);
  return {
    kind: 'linked',
    splitTextMode: initial.splitTextMode || null,
    mainIndex,
    mainId: main.id,
    extensionId: extension.id,
    trackId: track.id,
    mainMode,
    mainInteractive: !useMainWordTimestamps,
    mainTimestampLocked: useMainWordTimestamps,
    mainOffset: initialMainOffset,
    mainCutMs: initialMainCutMs,
    offset: initialOffset,
    // 联动拆分只有一个绝对切点；副轨的 offset 只负责选择文字边界。
    cutMs: initialMainCutMs,
    extensionCutMs: initialMainCutMs,
    extensionMode,
    fixedCutMs,
    feedbackPoint: initial.feedbackPoint || null,
    // 列表/编辑区唤起的弹窗提交后，刀光保留在列表原位置而不是波形切点。
    ninjaFromList: initial.ninjaFromList === true,
    cutSource: fixedCutMs != null
      ? 'pointer'
      : useMainWordTimestamps
        ? 'word-timestamps'
        : hasMainWordTimestamps ? 'word-timestamps-default' : 'text-estimate',
    initialLane: hasInitialTextPosition ? 'main' : null,
    locked: false,
  };
}



export function mainWaveformSplitState(mainIndex, initial = {}) {
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex];
  if (!main) return null;
  const mainMode = MaweMultiSubtitleCore.getMainSubtitleSplitMode(main);
  const hasMainWordTimestamps = AsrEditorUtils.hasUsableSplitTimestamps(main);
  const initialTime = Number.isFinite(initial.timeMs)
    ? initial.timeMs
    : splitTimeForTextOffset(main, initial.mainOffset ?? Math.floor(String(main.text || '').length / 2));
  const fixedCutMs = Number.isFinite(initial.timeMs) ? Math.round(initial.timeMs) : null;
  const initialOffset = splitOffsetNearTimeForModal(main, initialTime, mainMode);
  if (initialOffset == null) return null;
  return {
    kind: 'main',
    mainIndex,
    mainId: main.id,
    offset: initialOffset,
    mainOffset: initialOffset,
    mainCutMs: fixedCutMs ?? (hasMainWordTimestamps
      ? splitTimeForTextOffset(main, initialOffset)
      : splitCutTime(main, initialOffset, false)),
    feedbackPoint: initial.feedbackPoint || null,
    mainMode,
    fixedCutMs,
    cutSource: fixedCutMs != null
      ? 'pointer'
      : hasMainWordTimestamps ? 'word-timestamps-default' : 'text-estimate',
    locked: false,
  };
}



export function extensionOnlySplitState(extensionIndex, track, initial = {}) {
  const extension = track?.segments?.[extensionIndex];
  if (!extension || !track) return null;
  // 副字幕独立拆分同样要求总时长能容纳两侧各 100ms；不足时提交必然失败，
  // 直接提示原因，不再打开只会静默失败的弹窗。
  if (extension.end - extension.start < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.secondary.subtitle.is.shorter.than.200ms.so.it'), 'warning');
    return null;
  }
  const extensionMode = MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(track, extension);
  const hasInitialTextPosition = Number.isFinite(initial.extensionOffset);
  const initialTime = Number.isFinite(initial.timeMs)
    ? initial.timeMs
    : splitTimeForTextOffset(extension, initial.extensionOffset ?? Math.floor(String(extension.text || '').length / 2));
  // 从文字气泡进入时，timeMs 只用于定位视觉反馈；移动文字断点应重新估算时间。
  // 波形指针进入仍固定绝对时间，不随字幕文字断点调整。
  const fixedCutMs = initial.timeSource === 'text'
    ? null : Number.isFinite(initial.timeMs) ? Math.round(initial.timeMs) : null;
  const initialOffset = hasInitialTextPosition
    ? splitOffsetNearTextPositionForModal(extension.text, initial.extensionOffset, extensionMode)
    : AsrEditorUtils.nearestSubtitleSplitOffset(
      extension.text, initialTime, extension.start, extension.end, extensionMode,
    ) ?? splitOffsetNearTimeForModal(extension, initialTime, extensionMode);
  if (!Number.isInteger(initialOffset)) return null;
  return {
    kind: 'extension',
    splitTextMode: initial.splitTextMode || null,
    mainIndex: -1,
    extensionIndex,
    extensionId: extension.id,
    trackId: track.id,
    offset: initialOffset,
    extensionCutMs: fixedCutMs ?? splitTimeForTextOffset(extension, initialOffset),
    feedbackPoint: initial.feedbackPoint || null,
    // 列表/编辑区唤起的弹窗提交后，刀光保留在列表原位置而不是波形切点。
    ninjaFromList: initial.ninjaFromList === true,
    extensionMode,
    fixedCutMs,
    cutSource: fixedCutMs != null ? 'pointer' : 'text-estimate',
    locked: false,
  };
}



export function splitLaneElements(lane) {
  return lane === 'main'
    ? { laneEl: MaweDom.multiSubtitleSplitMainLane, textEl: MaweDom.multiSubtitleSplitMainText }
    : { laneEl: MaweDom.multiSubtitleSplitExtensionLane, textEl: MaweDom.multiSubtitleSplitText };
}



export function splitLaneLocked(state, lane) {
  return state?.lockedLanes?.[lane] === true;
}



export function splitLaneUsesMainTimestamp(state, lane) {
  return lane === 'main' && state?.kind === 'linked' && state.mainTimestampLocked === true;
}



  // 键盘可交互：⌚️ 时间码锚定的主轨和已用 Space/点击锁定的 lane 不响应移动键。
export function splitLaneKeyboardInteractive(state, lane) {
  return !splitLaneUsesMainTimestamp(state, lane) && !splitLaneLocked(state, lane);
}



export function splitLaneSegment(state, lane) {
  if (lane === 'main') return state?.mainIndex >= 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.mainIndex] : null;
  return MaweMultiSubtitleCore.extensionSegmentById(state?.extensionId, splitStateTrack(state));
}



  // 左右移动：在当前 lane 的合法断点序列中前进/后退一步。
export function stepSplitLaneOffset(state, lane, direction) {
  const segment = splitLaneSegment(state, lane);
  const mode = lane === 'main' ? state?.mainMode : state?.extensionMode;
  const current = lane === 'main' ? state?.mainOffset : state?.offset;
  const offsets = AsrEditorUtils.subtitleSplitOffsets(segment?.text || '', mode);
  if (!offsets.length) return null;
  if (direction < 0) {
    for (let index = offsets.length - 1; index >= 0; index -= 1) {
      if (offsets[index] < current) return offsets[index];
    }
    return null;
  }
  return offsets.find((offset) => offset > current) ?? null;
}



  // 上下移动：按渲染后的视觉行定位。gap 元素样式一致，同一行的 top 相同；
  // 行距约等于 line-height（36px），用远小于行距的容差聚类即可。
const SPLIT_LANE_LINE_TOLERANCE_PX = 10;



export function splitLaneGapLines(textEl) {
  return Array.from(textEl.querySelectorAll('.multi-subtitle-split-gap'))
    .map((gap) => {
      const rect = gap.getBoundingClientRect();
      return { gap, midX: rect.left + rect.width / 2, midY: rect.top + rect.height / 2 };
    })
    .sort((left, right) => left.midY - right.midY || left.midX - right.midX)
    .reduce((lines, entry) => {
      const current = lines[lines.length - 1];
      if (current && Math.abs(entry.midY - current.midY) <= SPLIT_LANE_LINE_TOLERANCE_PX) {
        current.entries.push(entry);
        return lines;
      }
      lines.push({ midY: entry.midY, entries: [entry] });
      return lines;
    }, []);
}



  // 上下移动：目标行上取与当前断点水平距离最近的 gap；单行或越界时返回 null。
export function verticalSplitLaneOffset(state, lane, direction) {
  const { textEl } = splitLaneElements(lane);
  if (!textEl) return null;
  const lines = splitLaneGapLines(textEl);
  if (lines.length < 2) return null;
  const currentOffset = lane === 'main' ? state?.mainOffset : state?.offset;
  let anchor = lines.flatMap((line) => line.entries)
    .find((entry) => Number(entry.gap.dataset.offset) === currentOffset);
  if (!anchor) {
    // 当前断点没有 gap 元素（如文字开头）时退回字符锚点，用行中点估算所在行。
    const charRect = Array.from(textEl.querySelectorAll('.multi-subtitle-split-char'))
      .find((char) => Number(char.dataset.offset) === currentOffset)
      ?.getBoundingClientRect();
    if (!charRect) return null;
    const anchorMidY = charRect.top + charRect.height / 2;
    const nearestLine = lines.reduce((best, line) => (
      Math.abs(line.midY - anchorMidY) < Math.abs(best.midY - anchorMidY) ? line : best
    ), lines[0]);
    const target = lines[lines.indexOf(nearestLine) + direction];
    if (!target) return null;
    const anchorMidX = charRect.left + charRect.width / 2;
    const picked = target.entries.reduce((best, entry) => (
      Math.abs(entry.midX - anchorMidX) < Math.abs(best.midX - anchorMidX) ? entry : best
    ), target.entries[0]);
    return picked ? Number(picked.gap.dataset.offset) : null;
  }
  const target = lines[lines.findIndex(
    (line) => line.entries.includes(anchor),
  ) + direction];
  if (!target) return null;
  const picked = target.entries.reduce((best, entry) => (
    Math.abs(entry.midX - anchor.midX) < Math.abs(best.midX - anchor.midX) ? entry : best
  ), target.entries[0]);
  return picked ? Number(picked.gap.dataset.offset) : null;
}



  // 键盘操作的 lane：优先看真实焦点，失焦（如点到复选框）时回退到上次记录。
export function splitKeyboardActiveLane(state) {
  if (document.activeElement === MaweDom.multiSubtitleSplitMainText) return 'main';
  if (document.activeElement === MaweDom.multiSubtitleSplitText) return 'extension';
  return state?.keyboardLane || null;
}



export function splitLaneVisible(lane) {
  const { laneEl } = splitLaneElements(lane);
  return Boolean(laneEl && !laneEl.hidden);
}



export function focusSplitLane(state, lane) {
  const { textEl } = splitLaneElements(lane);
  if (!textEl || !splitLaneVisible(lane)) return false;
  textEl.focus({ preventScroll: true });
  if (state) state.keyboardLane = lane;
  return true;
}



  // Tab 在主/副 lane 间切换：仅在联动模式且主轨可交互时可用。
export function splitKeyboardSwitchLane(state, current) {
  if (state?.kind !== 'linked') return null;
  if (splitLaneUsesMainTimestamp(state, 'main')) return null;
  if (current === 'main') return 'extension';
  if (current === 'extension') return 'main';
  return 'main';
}



  // Space 与鼠标点击同语义：锁定当前断点；再按一次解锁以便继续移动。
export function toggleSplitLaneKeyboardLock(state, lane) {
  if (state !== pendingLinkedSplit || !state.lockedLanes) return;
  if (splitLaneUsesMainTimestamp(state, lane)) return;
  state.lockedLanes[lane] = !splitLaneLocked(state, lane);
  updateLinkedSplitLockVisual();
  if (!splitLaneLocked(state, lane)) return;
  const submitted = maybeAutoSubmitLinkedSplit(state);
  // 键盘锁定后自动聚焦下一条未锁定的 lane（若有），WASD/空格 可连续操作；
  // 自动提交已接管或弹窗已关闭（提交成功）时不再移动焦点。
  if (submitted || state !== pendingLinkedSplit) return;
  const nextLane = splitKeyboardSwitchLane(state, lane);
  if (nextLane && !splitLaneLocked(state, nextLane)) focusSplitLane(state, nextLane);
}



  // 已锁定的 lane 上按移动键：闪烁边缘并提示先解锁再移动。
export function flashSplitLaneBlockedFeedback(lane) {
  const { textEl } = splitLaneElements(lane);
  if (textEl) {
    textEl.classList.remove('lane-move-blocked');
    void textEl.offsetWidth; // 强制重排，让动画可以重新触发
    textEl.classList.add('lane-move-blocked');
    textEl.addEventListener('animationend', () => {
      textEl.classList.remove('lane-move-blocked');
    }, { once: true });
  }
  MaweHint.flashHint(MAWE_I18N.t('ui.press.space.to.unlock.before.moving'), 'invalid');
}



export function syncLinkedSplitTime(state, activeLane, main, extension) {
  if (state?.kind !== 'linked' || !main || !extension) return;

  // 默认的主轨字词时间码是固定锚点；关闭该设置后，未锁定的当前 lane
  // 才能推动共享切点。另一条 lane 的文字 offset 随共享时间吸附到最近合法边界。
  const absoluteFixed = Number.isFinite(state.fixedCutMs);
  const mainFixed = !state.mainInteractive || splitLaneLocked(state, 'main');
  const extensionFixed = splitLaneLocked(state, 'extension');
  let cutMs = state.cutMs;
  if (absoluteFixed) {
    cutMs = state.fixedCutMs;
  } else if (mainFixed) {
    cutMs = state.mainCutMs;
  } else if (extensionFixed) {
    cutMs = state.extensionCutMs;
  } else {
    const source = activeLane === 'main' ? main : extension;
    const sourceOffset = activeLane === 'main' ? state.mainOffset : state.offset;
    cutMs = activeLane === 'main'
      && AsrEditorUtils.hasUsableSplitTimestamps(main)
      ? splitTimeForTextOffset(main, sourceOffset)
      : splitCutTime(source, sourceOffset, false);
  }
  if (!Number.isFinite(cutMs)) return;

  const sharedCutMs = Math.round(cutMs);
  state.cutMs = sharedCutMs;
  state.mainCutMs = sharedCutMs;
  state.extensionCutMs = sharedCutMs;

  if (!absoluteFixed && activeLane === 'main' && !extensionFixed) {
    const extensionOffset = AsrEditorUtils.nearestSubtitleSplitOffset(
      extension.text, sharedCutMs, extension.start, extension.end, state.extensionMode,
    );
    if (Number.isInteger(extensionOffset)) state.offset = extensionOffset;
  } else if (!absoluteFixed && activeLane === 'extension' && !mainFixed) {
    const mainOffset = AsrEditorUtils.nearestSubtitleSplitOffset(
      main.text, sharedCutMs, main.start, main.end, state.mainMode,
    );
    if (Number.isInteger(mainOffset)) state.mainOffset = mainOffset;
  }
}



export function splitCutTime(segment, offset, useWordTimestamps = false) {
  if (useWordTimestamps) return Math.round(splitTimeForTextOffset(segment, offset));
  const text = String(segment?.text || '');
  const tokens = splitStyleTokens(text, currentSplitStyleSettings());
  const fraction = splitVisibleLength(text, 0, Number(offset || 0), tokens)
    / Math.max(1, splitVisibleLength(text, 0, text.length, tokens));
  return Math.round(Number(segment?.start || 0)
    + (Number(segment?.end || 0) - Number(segment?.start || 0)) * fraction);
}



export function setSplitPreviewLine(label, parts) {
  const row = document.createElement('div');
  row.className = 'multi-subtitle-split-preview-line';
  const labelEl = document.createElement('span');
  labelEl.className = 'multi-subtitle-split-preview-label';
  labelEl.textContent = `${label}：`;
  const left = document.createElement('span');
  left.className = 'multi-subtitle-split-preview-left';
  left.textContent = parts.left;
  const separator = document.createElement('span');
  separator.className = 'multi-subtitle-split-preview-separator';
  separator.textContent = ' / ';
  const right = document.createElement('span');
  right.className = 'multi-subtitle-split-preview-right';
  right.textContent = parts.right;
  row.append(labelEl, left, separator, right);
  MaweDom.multiSubtitleSplitPreview.appendChild(row);
}



export function updateSplitLaneVisual(state, lane) {
  const { textEl } = splitLaneElements(lane);
  if (!textEl) return;
  const offset = lane === 'main' ? state?.mainOffset : state?.offset;
  const timestampLocked = splitLaneUsesMainTimestamp(state, lane);
  textEl.classList.toggle('timestamp-locked', timestampLocked);
  textEl.querySelectorAll('.multi-subtitle-split-char').forEach((character) => {
    const charOffset = Number(character.dataset.offset || 0);
    character.classList.toggle('split-left', charOffset <= offset);
    character.classList.toggle('split-right', charOffset > offset);
  });
  textEl.querySelectorAll('.multi-subtitle-split-gap').forEach((gap) => {
    gap.classList.toggle('active', Number(gap.dataset.offset) === offset);
    gap.classList.toggle('timestamp-locked', timestampLocked);
  });
}



export function renderSplitLane(state, lane) {
  const { laneEl, textEl } = splitLaneElements(lane);
  if (!laneEl || !textEl) return;
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state?.mainIndex];
  const track = MaweMultiSubtitleCore.getExtensionTrack(state?.trackId);
  const extension = MaweMultiSubtitleCore.extensionSegmentById(state?.extensionId, track);
  const isMain = lane === 'main';
  const displaySegment = isMain ? main : extension;
  const displayMode = isMain ? state?.mainMode : state?.extensionMode;
  const timestampLocked = splitLaneUsesMainTimestamp(state, lane);
  const heading = laneEl.querySelector('h4');
  if (heading) {
    heading.textContent = timestampLocked
      ? MAWE_I18N.t('ui.the.main.subtitle.will.split.here.by.timecode')
      : isMain ? MAWE_I18N.t('ui.main.subtitle.split') : MAWE_I18N.t('ui.secondary.subtitle.split');
  }
  laneEl.classList.toggle('timestamp-locked-lane', timestampLocked);
  const visible = Boolean(displaySegment) && (isMain
    ? state?.kind === 'main' || state?.mainInteractive || timestampLocked
    : state?.kind !== 'main');
  laneEl.hidden = !visible;
  if (!visible) return;
  textEl.replaceChildren();
  textEl.classList.toggle('timestamp-locked', timestampLocked);
  const legalOffsets = new Set(AsrEditorUtils.subtitleSplitOffsets(displaySegment.text, displayMode));
  const characters = Array.from(displaySegment.text || '');
  let offset = 0;
  const appendCharacter = (character, characterOffset) => {
    const characterSpan = document.createElement('span');
    characterSpan.className = 'multi-subtitle-split-char';
    characterSpan.dataset.offset = String(characterOffset);
    characterSpan.textContent = character;
    textEl.appendChild(characterSpan);
  };
  const appendGap = (splitOffset, whitespace = '', extraClass = '') => {
    const gap = document.createElement('span');
    gap.className = 'multi-subtitle-split-gap';
    if (extraClass) gap.classList.add(extraClass);
    gap.dataset.offset = String(splitOffset);
    if (timestampLocked) {
      gap.setAttribute('aria-disabled', 'true');
    } else {
      gap.setAttribute('role', 'button');
      gap.setAttribute('aria-label', `在第 ${splitOffset} 个字符后拆分`);
    }
    // 保留原始空白；只有当前选中的断点通过 CSS 将这个空白替换成剪刀。
    gap.textContent = whitespace;
    textEl.appendChild(gap);
  };
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    if (/\s/u.test(character)) {
      let runEnd = index;
      let runOffset = offset + character.length;
      while (runEnd + 1 < characters.length && /\s/u.test(characters[runEnd + 1])) {
        runEnd += 1;
        runOffset += characters[runEnd].length;
      }
      if (legalOffsets.has(runOffset)) {
        appendGap(runOffset, characters.slice(index, runEnd + 1).join(''));
      }
      else {
        for (let whitespaceIndex = index; whitespaceIndex <= runEnd; whitespaceIndex += 1) {
          offset += characters[whitespaceIndex].length;
          appendCharacter(characters[whitespaceIndex], offset);
        }
      }
      if (legalOffsets.has(runOffset)) offset = runOffset;
      else offset = runOffset;
      index = runEnd;
      continue;
    }
    if (displayMode === 'word' && AsrEditorUtils.isWordSplitConnector(character)) {
      let runEnd = index;
      let runOffset = offset + character.length;
      while (
        runEnd + 1 < characters.length
        && AsrEditorUtils.isWordSplitConnector(characters[runEnd + 1])
      ) {
        runEnd += 1;
          runOffset += characters[runEnd].length;
      }
      if (!legalOffsets.has(offset) && !legalOffsets.has(runOffset)) {
        for (let connectorIndex = index; connectorIndex <= runEnd; connectorIndex += 1) {
          offset += characters[connectorIndex].length;
          appendCharacter(characters[connectorIndex], offset);
        }
      } else {
        // 符号本身是独立 token；前一个普通字符后的 gap 已由上方逻辑插入，
        // 这里保留符号，并在符号之后插入另一个零宽断点。
        for (let connectorIndex = index; connectorIndex <= runEnd; connectorIndex += 1) {
          offset += characters[connectorIndex].length;
          appendCharacter(characters[connectorIndex], offset);
        }
        if (legalOffsets.has(runOffset)) appendGap(runOffset, '', 'connector-gap');
      }
      offset = runOffset;
      index = runEnd;
      continue;
    }
    offset += character.length;
    appendCharacter(character, offset);
    if (legalOffsets.has(offset)) {
      const nextCharacter = characters[index + 1];
      const connectorGap = displayMode === 'word'
        && AsrEditorUtils.isWordSplitConnector(nextCharacter);
      appendGap(offset, '', connectorGap ? 'connector-gap' : '');
    }
  }
  if (timestampLocked) {
    textEl.setAttribute('aria-label', MAWE_I18N.t('ui.main.subtitle.timecode.split.position.not.interactive'));
    textEl.setAttribute('aria-readonly', 'true');
    textEl.setAttribute('aria-disabled', 'true');
    textEl.setAttribute('tabindex', '-1');
    textEl.title = MAWE_I18N.t('ui.the.main.subtitle.splits.here.by.timecode.not.interactive');
    textEl.onmousemove = null;
    textEl.onclick = null;
  } else {
    textEl.removeAttribute('aria-readonly');
    textEl.removeAttribute('aria-disabled');
    textEl.setAttribute('tabindex', '0');
    textEl.setAttribute('aria-label', isMain ? MAWE_I18N.t('ui.choose.a.main.subtitle.split.point') : MAWE_I18N.t('ui.choose.a.secondary.subtitle.split.point.2'));
    textEl.title = MAWE_I18N.t('ui.move.the.pointer.to.choose.a.split.point.and');
    textEl.onmousemove = (event) => {
      if (splitLaneLocked(pendingLinkedSplit, lane)) return;
      const target = event.target;
      const gap = target?.closest?.('.multi-subtitle-split-gap');
      if (gap && textEl.contains(gap)) {
        updateLinkedSplitPreview(Number(gap.dataset.offset), lane);
        return;
      }
      const rawOffset = caretCharFromPoint(textEl, event.clientX, event.clientY);
      if (rawOffset != null) updateLinkedSplitPreview(rawOffset, lane);
    };
    textEl.onclick = (event) => {
      const current = pendingLinkedSplit;
      if (!current) return;
      if (splitLaneLocked(current, lane)) {
        current.lockedLanes[lane] = false;
        updateLinkedSplitLockVisual();
        return;
      }
      const target = event.target;
      const gap = target?.closest?.('.multi-subtitle-split-gap');
      const rawOffset = gap && textEl.contains(gap)
        ? Number(gap.dataset.offset)
        : caretCharFromPoint(textEl, event.clientX, event.clientY);
      if (rawOffset != null) updateLinkedSplitPreview(rawOffset, lane);
      current.lockedLanes[lane] = true;
      updateLinkedSplitLockVisual();
      maybeAutoSubmitLinkedSplit(current);
    };
  }
  updateSplitLaneVisual(state, lane);
}



export function renderLinkedSplitText(state) {
  if (!state) return;
  state.lockedLanes = { main: false, extension: false };
  if (MaweDom.multiSubtitleSplitTimestampHint) {
    MaweDom.multiSubtitleSplitTimestampHint.hidden = state.mainTimestampLocked !== true;
  }
  if (MaweDom.multiSubtitleSplitTitle) {
    MaweDom.multiSubtitleSplitTitle.textContent = state.splitMerge
      ? (state.splitMerge.direction === 'previous' ? MAWE_I18N.t('ui.split.merge.into.previous') : MAWE_I18N.t('ui.split.merge.into.next'))
      : state.kind === 'main'
      ? MAWE_I18N.t('ui.choose.a.main.subtitle.split.point')
      : state.kind === 'extension'
        ? MAWE_I18N.t('ui.choose.a.secondary.subtitle.split.point')
        : state.kind === 'overlay'
          ? MAWE_I18N.t('ui.split.overlay')
          : state.mainInteractive
            ? MAWE_I18N.t('ui.split.both')
            : MAWE_I18N.t('ui.main.subtitle.positioned.by.timecode.choose.the.secondary.subtitle');
  }
  renderSplitLane(state, 'main');
  renderSplitLane(state, 'extension');
  const initialLane = state.initialLane || (state.kind === 'main'
    ? 'main'
    : state.kind === 'extension'
      ? 'extension'
      : state.mainInteractive ? 'main' : 'extension');
  updateLinkedSplitPreview(
    state.kind === 'main' ? state.mainOffset
      : state.kind === 'extension' || state.kind === 'overlay' ? state.offset : state.mainOffset,
    initialLane,
  );
  // 弹窗打开即聚焦初始 lane，让 WASD/方向键/Space 直接可用；
  // ⌚️ 时间码锚定的主轨不可交互，回落到副轨。
  state.keyboardLane = splitLaneUsesMainTimestamp(state, initialLane) ? 'extension' : initialLane;
  focusSplitLane(state, state.keyboardLane);
}



export function updateLinkedSplitLockVisual() {
  const state = pendingLinkedSplit;
  const mainLocked = splitLaneLocked(state, 'main');
  const extensionLocked = splitLaneLocked(state, 'extension');
  MaweDom.multiSubtitleSplitMainText?.classList.toggle('locked', mainLocked);
  MaweDom.multiSubtitleSplitText?.classList.toggle('locked', extensionLocked);
  [
    ['main', MaweDom.multiSubtitleSplitMainText],
    ['extension', MaweDom.multiSubtitleSplitText],
  ].forEach(([lane, textEl]) => {
    if (!textEl) return;
    const timestampLocked = splitLaneUsesMainTimestamp(state, lane);
    textEl.classList.toggle('locked', !timestampLocked && splitLaneLocked(state, lane));
    textEl.title = timestampLocked
      ? MAWE_I18N.t('ui.the.main.subtitle.splits.here.by.timecode.not.interactive')
      : splitLaneLocked(state, lane)
        ? MAWE_I18N.t('ui.split.locked')
        : MAWE_I18N.t('ui.move.the.pointer.to.choose.a.split.point.and');
    textEl.querySelectorAll('.multi-subtitle-split-gap').forEach((gap) => {
      gap.classList.toggle(
        'locked',
        !timestampLocked && splitLaneLocked(state, lane) && gap.classList.contains('active'),
      );
    });
  });
  MaweDom.multiSubtitleSplitPreview?.classList.toggle('locked', mainLocked || extensionLocked);
}



export function isSplitAutoSubmitEnabled() {
  return MaweDom.multiSubtitleSplitAutoSubmit
    ? MaweDom.multiSubtitleSplitAutoSubmit.checked
    : MaweSettings.EDITOR_SETTINGS.splitAutoSubmit;
}



export function splitAutoSubmitReady(state) {
  if (!state?.valid || state.splitMerge) return false;
  if (state.kind === 'main') return splitLaneLocked(state, 'main');
  if (state.kind === 'extension' || state.kind === 'overlay') {
    return splitLaneLocked(state, 'extension');
  }
  // 字词时间码已固定主轨切点时，主轨没有可交互的确认步骤。
  const mainReady = !state.mainInteractive || splitLaneLocked(state, 'main');
  return mainReady && splitLaneLocked(state, 'extension');
}



export function maybeAutoSubmitLinkedSplit(state) {
  if (state !== pendingLinkedSplit || !isSplitAutoSubmitEnabled() || !splitAutoSubmitReady(state)) {
    return false;
  }
  confirmLinkedSplit();
  return true;
}



export function splitCutSourceHint(state) {
  if (state?.cutSource === 'pointer') return MAWE_I18N.t('ui.the.split.position.is.fixed.to.the.waveform.pointer');
  if (state?.cutSource === 'word-timestamps') return MAWE_I18N.t('ui.the.split.position.is.inferred.from.word.timestamps');
  if (state?.cutSource === 'word-timestamps-default') return MAWE_I18N.t('ui.the.default.position.follows.the.main.subtitle.word.timestamps');
  return '';
}



export function renderSplitMeta(text, state) {
  if (!MaweDom.multiSubtitleSplitMeta) return;
  MaweDom.multiSubtitleSplitMeta.replaceChildren();
  MaweDom.multiSubtitleSplitMeta.appendChild(document.createTextNode(text));
  const hint = splitCutSourceHint(state);
  if (!hint) return;
  const hintEl = document.createElement('span');
  hintEl.className = 'multi-subtitle-split-cut-hint';
  const translatedHint = hint;
  hintEl.textContent = `（${translatedHint}）`;
  MaweDom.multiSubtitleSplitMeta.appendChild(hintEl);
}



function completeStyledSplitPreviewParts(text, parts) {
  const styled = splitStyledTextParts(text, parts, currentSplitStyleSettings());
  if (!styled) return null;
  const completed = AsrEditorUtils.completeSplitMassPairs(
    styled.left, styled.right, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
  );
  return { ...styled, left: completed.left, right: completed.right };
}


export function updateLinkedSplitPreview(offset, lane = 'extension') {
  const state = pendingLinkedSplit;
  if (!state) return false;
  const track = splitStateTrack(state);
  const main = state.mainIndex >= 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.mainIndex] : null;
  const extension = MaweMultiSubtitleCore.extensionSegmentById(state.extensionId, track);
  const mainOnly = state.kind === 'main';
  const extensionOnly = state.kind === 'extension' || state.kind === 'overlay';
  if ((!mainOnly && !extensionOnly && !main) || (!mainOnly && !extension)) return false;

  if (lane === 'main' && main) {
    const requestedOffset = Math.max(0, Math.min(String(main.text || '').length, Math.round(Number(offset) || 0)));
    const legalOffsets = AsrEditorUtils.subtitleSplitOffsets(main.text, state.mainMode);
    state.mainOffset = legalOffsets.length
      ? legalOffsets.reduce((best, candidate) => (
        Math.abs(candidate - requestedOffset) < Math.abs(best - requestedOffset) ? candidate : best
      ), legalOffsets[0])
      : fallbackSplitOffset(main.text, requestedOffset);
    if (!Number.isInteger(state.mainOffset)) return false;
    const mainHasWordTimestamps = AsrEditorUtils.hasUsableSplitTimestamps(main);
    state.mainCutMs = Number.isFinite(state.fixedCutMs)
      ? state.fixedCutMs
      : mainHasWordTimestamps
        ? splitTimeForTextOffset(main, state.mainOffset)
        : splitCutTime(main, state.mainOffset, false);
  } else if (extension) {
    const requestedOffset = Math.max(
      0,
      Math.min(String(extension.text || '').length, Math.round(Number(offset) || 0)),
    );
    const legalOffsets = AsrEditorUtils.subtitleSplitOffsets(extension.text, state.extensionMode);
    state.offset = legalOffsets.length
      ? legalOffsets.reduce((best, candidate) => (
        Math.abs(candidate - requestedOffset) < Math.abs(best - requestedOffset) ? candidate : best
      ), legalOffsets[0])
      : fallbackSplitOffset(extension.text, requestedOffset);
    if (!Number.isInteger(state.offset)) return false;
    state.extensionCutMs = Number.isFinite(state.fixedCutMs)
      ? state.fixedCutMs : splitCutTime(extension, state.offset, false);
  }

  if (state.kind === 'linked') syncLinkedSplitTime(state, lane, main, extension);

  const mainMode = state.mainMode || (main && MaweMultiSubtitleCore.getMainSubtitleSplitMode(main));
  let mainParts = main
    ? AsrEditorUtils.splitSubtitleText(main.text, state.mainOffset, mainMode)
    : null;
  if (mainParts && state.splitTextMode !== 'duplicate') {
    // 渐进拆分与普通拆分同样做刀点吸附与符号补齐：预览里的左半句就是
    // 确认后落库的完整独立句（右半句由下方预览分支替换为整句原文）。
    mainParts = completeStyledSplitPreviewParts(main.text, mainParts);
  }
  const extensionParts = extension
    ? completeStyledSplitPreviewParts(extension.text,
      AsrEditorUtils.splitSubtitleText(extension.text, state.offset, state.extensionMode))
    : null;
  const mainTextValid = !main || Boolean(mainParts);
  const extensionTextValid = !extension || Boolean(extensionParts);
  const mainTimingValid = !main || Boolean(mainParts
    && state.mainCutMs - main.start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
    && main.end - state.mainCutMs >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS);
  let extensionTimingValid = !extension || Boolean(extensionParts
    && state.extensionCutMs - extension.start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
    && extension.end - state.extensionCutMs >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS);
  if (state.splitMerge && extensionOnly && extensionTimingValid && extension.items?.length) {
    // A real word gap can leave less than 100 ms on one side of an otherwise valid text cut.
    const bounds = splitItemsAtChar(extension, extensionParts.offset, state.extensionCutMs,
      { preserveCutMs: Number.isFinite(state.fixedCutMs) });
    extensionTimingValid = bounds.leftEndMs - extension.start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
      && extension.end - bounds.rightStartMs >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS;
  }
  const mainValid = mainTextValid && mainTimingValid;
  const extensionValid = extensionTextValid && extensionTimingValid;
  const valid = mainValid && extensionValid;
  const textValid = mainTextValid && extensionTextValid;
  const forceSegments = [main, extension].filter(Boolean);
  state.cutMs = extensionOnly ? state.extensionCutMs : state.mainCutMs;
  state.textValid = textValid;
  state.timingValid = mainTimingValid && extensionTimingValid;
  state.mainTimingValid = Boolean(mainTimingValid);
  state.duplicateTimingValid = duplicateSplitTimingIsValid(state);
  state.forceCutMs = textValid
    ? forceSplitCutForSegments(forceSegments, state.cutMs)
    : null;
  state.forceEligible = textValid && !state.timingValid && Number.isFinite(state.forceCutMs);
  // 联动模式下，副轨无法形成合法拆分（文本断点非法，或最短 100ms 钳制也救不回来）、
  // 而主轨自身仍可拆时，允许降级为「只拆主轨并解除绑定」，避免主轨被副轨阻塞。
  state.mainOnlyFallbackEligible = false;
  if (state.kind === 'linked' && main && extension && mainTextValid && !valid && !state.forceEligible) {
    const mainRescuable = mainTimingValid
      || Number.isFinite(forceSplitCutForSegments([main], state.mainCutMs));
    const extensionRescuable = extensionTextValid && (extensionTimingValid
      || Number.isFinite(forceSplitCutForSegments([extension], state.extensionCutMs)));
    state.mainOnlyFallbackEligible = mainRescuable && !extensionRescuable;
  }
  if (valid) state.forceSplitArmed = false;
  state.valid = valid;
  updateSplitLaneVisual(state, 'main');
  updateSplitLaneVisual(state, 'extension');
  if (MaweDom.multiSubtitleSplitMeta) {
    if (mainOnly) {
      renderSplitMeta(`主轨：${MaweMultiSubtitleCore.splitModeLabel(state.mainMode)} · 切点 ${fmtShort(state.mainCutMs)} · 字符位置 ${state.mainOffset ?? '—'}`, state);
    } else if (extensionOnly) {
      renderSplitMeta(`副轨：${MaweMultiSubtitleCore.splitModeLabel(state.extensionMode)} · 切点 ${fmtShort(state.extensionCutMs)}`, state);
    } else {
      const mainLabel = state.mainTimestampLocked
        ? `⌚️主轨时间码锚点 ${fmtShort(state.mainCutMs)}`
        : state.mainInteractive
          ? `主轨文字断点 ${state.mainOffset ?? '—'}`
          : `主轨字词锚点 ${fmtShort(state.mainCutMs)}`;
      renderSplitMeta(`${mainLabel} · 副轨文字断点 ${state.offset ?? '—'} · 共用绝对切点 ${fmtShort(state.cutMs)}`, state);
    }
  }
  if (MaweDom.multiSubtitleSplitPreview) {
    MaweDom.multiSubtitleSplitPreview.replaceChildren();
    if (mainParts && !extensionOnly) {
      const mainText = String(main.text || '');
      const previewParts = state.splitTextMode === 'duplicate'
        ? { ...mainParts, left: mainText, right: mainText }
        : state.splitTextMode === 'progressive' ? { ...mainParts, right: mainText } : mainParts;
      setSplitPreviewLine('主', previewParts);
    }
    if (extensionParts && !mainOnly) {
      // A linked secondary cue follows the ordinary split. Special modes
      // still apply when the secondary or overlay cue is split on its own.
      const extensionText = String(extension.text || '');
      const previewParts = extensionOnly && state.splitTextMode === 'duplicate'
        ? { ...extensionParts, left: extensionText, right: extensionText }
        : extensionOnly && state.splitTextMode === 'progressive'
          ? { ...extensionParts, right: extensionText } : extensionParts;
      setSplitPreviewLine('副', previewParts);
    }
    if (!mainValid || !extensionValid) {
      const error = document.createElement('div');
      error.textContent = MAWE_I18N.t('ui.both.parts.must.be.valid.text.at.the.split');
      MaweDom.multiSubtitleSplitPreview.appendChild(error);
    }
  }
  if (MaweDom.multiSubtitleSplitError) {
    MaweDom.multiSubtitleSplitError.textContent = valid ? '' : (state.mainOnlyFallbackEligible
      ? MAWE_I18N.t('ui.split.mainOnly')
      : extensionOnly
        ? MAWE_I18N.t('ui.split.minimumSecondary')
        : MAWE_I18N.t('ui.split.minimumBoth'));
  }
  if (MaweDom.multiSubtitleSplitConfirm) {
    MaweDom.multiSubtitleSplitConfirm.disabled = !valid && !state.mainOnlyFallbackEligible;
  }
  const autoSubmit = MaweDom.multiSubtitleSplitAutoSubmit?.closest('label');
  if (autoSubmit) autoSubmit.hidden = Boolean(state.splitMerge);
  if (MaweDom.multiSubtitleSplitConfirm) {
    MaweDom.multiSubtitleSplitConfirm.textContent = state.splitMerge ? MAWE_I18N.t('ui.split.and.merge.keys') : MAWE_I18N.t('ui.split.enter.b');
  }
  // 拆分选项控件可能缺席，使用时再查找。
  const multiSubtitleSplitDuplicate = /** @type {HTMLButtonElement} */ (document.getElementById('multi-subtitle-split-duplicate'));
  if (multiSubtitleSplitDuplicate) {
    multiSubtitleSplitDuplicate.hidden = Boolean(state.splitMerge);
    multiSubtitleSplitDuplicate.disabled = !state.duplicateTimingValid;
  }
  updateLinkedSplitLockVisual();
  return valid;
}



export function closeLinkedSplitModal() {
  clearSplitTimestampWarning();
  MaweDom.multiSubtitleSplitModal?.classList.remove('show');
  [MaweDom.multiSubtitleSplitMainText, MaweDom.multiSubtitleSplitText].forEach((textEl) => {
    textEl?.classList.remove('locked');
    if (textEl) textEl.title = '';
  });
  MaweDom.multiSubtitleSplitPreview?.classList.remove('locked');
  pendingLinkedSplit = null;
}



export function openMainWaveformSplitModal(mainIndex, timeMs, { splitTextMode = null } = {}) {
  if (MaweMultiSubtitleCore.multiSubtitleVisible() && MaweMultiSubtitleCore.bindingForMainIndex(mainIndex)) {
    pendingLinkedSplit = linkedSplitState(mainIndex, { timeMs, splitTextMode });
    if (!pendingLinkedSplit) return false;
    MaweDom.multiSubtitleSplitModal?.classList.add('show');
    renderLinkedSplitText(pendingLinkedSplit);
    return true;
  }
  const state = mainWaveformSplitState(mainIndex, { timeMs });
  if (state) state.splitTextMode = splitTextMode;
  if (!state) {
    MaweHint.flashHint(MAWE_I18N.t('ui.this.subtitle.has.no.usable.text.boundary'), 'invalid');
    return false;
  }
  state.feedbackPoint = MaweCoreState.waveformEditor?.getSplitPointAtTime?.(timeMs, 'main') || null;
  pendingLinkedSplit = state;
  MaweDom.multiSubtitleSplitModal?.classList.add('show');
  renderLinkedSplitText(state);
  return true;
}



export function openExtensionSplitModal(
  extensionIndex,
  timeMs,
  track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
  initial = {},
) {
  const state = extensionOnlySplitState(extensionIndex, track, { timeMs, ...initial });
  if (!state) {
    MaweHint.flashHint(MAWE_I18N.t('ui.this.secondary.subtitle.has.no.usable.text.boundary'), 'invalid');
    return false;
  }
  state.feedbackPoint = state.feedbackPoint
    || MaweCoreState.waveformEditor?.getSplitPointAtTime?.(timeMs, 'extension') || null;
  pendingLinkedSplit = state;
  MaweDom.multiSubtitleSplitModal?.classList.add('show');
  renderLinkedSplitText(state);
  return true;
}



function flashSplitSuccess(message) {
  if (!message) return;
  // 关闭拆分弹窗后，刚加载完媒体的提示也可能挡住「撤销」。
  MaweHint.clearMediaSuccessHint();
  MaweHint.flashHint(message, 'success', { position: 'bottom-right', passive: true });
}

function splitMergeTarget(trackKind, segments, index, direction, track) {
  const neighborIndex = index + (direction === 'previous' ? -1 : 1);
  const cue = segments?.[index];
  const neighbor = segments?.[neighborIndex];
  if (!cue || !neighbor) return { reason: '同轨没有可合并的相邻字幕' };
  const [first, second] = direction === 'previous' ? [neighbor, cue] : [cue, neighbor];
  if (first.end > second.start) return { reason: '相邻字幕时间重叠，无法安全合并' };
  const isBound = (i) => trackKind === 'main'
    ? MaweMultiSubtitleCore.bindingForMainIndex(i)
    : trackKind === 'extension' && MaweMultiSubtitleCore.bindingForExtensionIndex(i, track);
  if (isBound(index) || isBound(neighborIndex)) return { reason: '请先解除相邻字幕的主副绑定' };
  const cleanup = MaweBoot.DATA.gap_remove?.provenance?.sources?.ai_cleanup;
  if (trackKind === 'main' && Array.isArray(cleanup)
      && cleanup.some(item => [cue.id, neighbor.id].includes(item.cleanup_scope?.segment_id)
        && item.cleanup_scope?.segment_id)) {
    return { reason: '相邻字幕关联了局部剪除范围，无法安全合并' };
  }
  // Keep both IDs and all cue metadata. Only moving between compatible
  // render contexts can preserve the moved half's appearance.
  const sameField = (key) => JSON.stringify(cue[key] ?? null) === JSON.stringify(neighbor[key] ?? null);
  if (Boolean(cue.disabled) !== Boolean(neighbor.disabled)
      || !['assOverride', 'cue_style_id', 'speaker', 'speaker_id', 'review', 'color_group_id', 'sticker_group_id'].every(sameField)) {
    return { reason: '相邻字幕样式或标记不同，无法安全合并' };
  }
  return { neighborIndex, cue, neighbor };
}

function openSplitThenMerge(trackKind, index, direction, { timeMs = null, textOffset = null, track = null } = {}) {
  commitCuePanelEdit();
  const segments = trackKind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : track?.segments;
  const target = splitMergeTarget(trackKind, segments, index, direction, track);
  if (target.reason) {
    MaweHint.flashHint(target.reason, 'warning');
    return false;
  }
  const initial = { timeMs, ...(Number.isFinite(textOffset)
    ? { mainOffset: textOffset, extensionOffset: textOffset, timeSource: 'text' } : {}) };
  const state = trackKind === 'main'
    ? mainWaveformSplitState(index, initial)
    : extensionOnlySplitState(index, track, initial);
  if (!state) {
    MaweHint.flashHint(MAWE_I18N.t('ui.this.subtitle.has.no.usable.text.boundary'), 'invalid');
    return false;
  }
  state.kind = trackKind;
  state.splitMerge = { direction, cue: target.cue, neighbor: target.neighbor,
    fingerprint: JSON.stringify([target.cue, target.neighbor]) };
  pendingLinkedSplit = state;
  MaweDom.multiSubtitleSplitModal?.classList.add('show');
  renderLinkedSplitText(state);
  return true;
}

function splitMergeLiveTarget(state) {
  const kind = state.kind;
  const track = kind === 'extension' ? MaweMultiSubtitleCore.getExtensionTrack(state.trackId)
    : kind === 'overlay' ? getOverlayTrack() : null;
  const segments = kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : track?.segments;
  const index = segments?.indexOf(state.splitMerge.cue) ?? -1;
  // The preview reads mainIndex. Reject moved/replaced cues before updating
  // it, so a cached index can never supply another cue's cut position.
  if (index < 0 || (kind === 'main' && index !== state.mainIndex)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.split.merge.choose.again'), 'warning');
    return null;
  }
  const target = splitMergeTarget(kind, segments, index, state.splitMerge.direction, track);
  if (target.reason || target.neighbor !== state.splitMerge.neighbor
      || JSON.stringify([target.cue, target.neighbor]) !== state.splitMerge.fingerprint) {
    MaweHint.flashHint(target.reason || '字幕已变更，请重新选择拆分点', 'warning');
    return null;
  }
  return { cue: target.cue, neighbor: target.neighbor, neighborIndex: target.neighborIndex, track, segments, index };
}

function commitSplitThenMerge(state, { cue, neighbor, neighborIndex, track, segments, index }) {
  const kind = state.kind;
  const { direction } = state.splitMerge;
  const main = kind === 'main';
  const mode = main ? state.mainMode : state.extensionMode;
  const pair = buildSplitPair(cue, main ? state.mainOffset : state.offset,
    main ? state.mainCutMs : state.extensionCutMs, cue.id, true, mode,
    { preserveCutMs: Number.isFinite(state.fixedCutMs), headIndex: index });
  if (!pair) {
    MaweHint.flashHint(MAWE_I18N.t('ui.split.minimum.duration'), 'warning');
    return false;
  }
  const previous = direction === 'previous';
  const kept = previous ? pair.right : pair.left;
  const moved = previous ? pair.left : pair.right;
  const ordered = previous ? [neighbor, moved] : [moved, neighbor];
  const separator = MaweMultiSubtitleCore.mergeJoinSeparatorForMode(mode);
  const join = AsrEditorUtils.joinSegmentTextsMassFold(
    ordered, separator, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    { deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false },
  );
  // A compound edit can be replayed as two replacements, not a splice: IDs
  // and group indices remain unchanged. Retain both cues' own metadata.
  const nextCue = { ...cue, start: kept.start, end: kept.end, text: kept.text, items: kept.items, _dirty: true };
  const nextNeighbor = { ...neighbor, start: ordered[0].start, end: ordered[1].end,
    text: join.text,
    // For dedup keep the receiving cue's timing when it already has items;
    // the repeated half is deliberately represented only once.
    items: join.deduplicated && neighbor.items?.length ? neighbor.items : join.items.length ? join.items : null,
    _dirty: true };
  if ((cue.items?.length && (!kept.items?.length || !moved.items?.length))
      || (neighbor.items?.length && !nextNeighbor.items?.length)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.split.merge.word.timing'), 'warning');
    return false;
  }
  const before = neighborIndex < index ? nextNeighbor : nextCue;
  const after = neighborIndex < index ? nextCue : nextNeighbor;
  for (const updated of [nextCue, nextNeighbor]) {
    // Clone timing items: timebase projection must not mutate the undo baseline.
    // The project serializer omits an empty item list; use the same shape
    // before and after replay, including subtitle and overlay tracks.
    if (updated.items?.length) updated.items = updated.items.map(item => ({ ...item }));
    else delete updated.items;
    syncSegmentTimebase(updated, projectTimebase());
  }
  const crossesOtherCue = segments.some((item, i) => (
    i !== index && i !== neighborIndex
    && nextNeighbor.start < item.end && item.start < nextNeighbor.end
  ));
  if (before.end > after.start || crossesOtherCue) {
    MaweHint.flashHint(MAWE_I18N.t('ui.split.merge.time.overlap'), 'warning');
    return false;
  }
  return MaweCommands.run('拆分后合并', (command) => {
    clearSelection({ silent: true, commitCuePanel: false });
    segments[index] = nextCue;
    segments[neighborIndex] = nextNeighbor;
    if (main) MaweMultiSubtitleCore.markMainSegmentsDirty([nextCue, nextNeighbor]);
    else if (kind === 'extension') MaweMultiSubtitleCore.markMultiSubtitleDirty();
    else track._dirty = true;
    syncTimelineGroupRanges();
    closeLinkedSplitModal();
    command.commit({ cueList: true });
    if (main) selectOnly(index);
    else if (kind === 'extension') selectOnlyExtension(index);
    else {
      MaweState.selection.add('overlay', index);
      MaweState.selection.overlayAnchor = index;
      setCuePanelTarget('overlay', index);
    }
    MaweViewUpdates.invalidate({ preview: 'update' });
    MaweHint.flashHint(previous ? MAWE_I18N.t('ui.split.merged.previous') : MAWE_I18N.t('ui.split.merged.next'), 'success');
    return true;
  }, { captureView: true });
}

export function commitMainWaveformSplit(
  state,
  {
    force = false,
    duplicateText = false,
    successMessage = '已按选择的断点拆分主字幕',
  } = {},
) {
  // 波形入口可能是在当前字幕面板仍有未提交编辑时触发；先完成面板编辑，
  // 再为“拆分”建立快照，确保一次撤销能回到拆分前的完整字幕状态。
  commitCuePanelEdit();
  const mainIndex = state.mainIndex;
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex];
  if (!main) return false;
  const splitMs = force
    ? forceSplitCutForSegments([main], state.cutMs)
    : state.cutMs;
  if (!Number.isFinite(splitMs)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
    return false;
  }
  const splitAlignmentOptions = {
    preserveCutMs: force || Number.isFinite(state.fixedCutMs),
    forceCut: force,
  };
  const pair = buildSplitPair(
    main,
    state.mainOffset,
    splitMs,
    main.id || `main-${mainIndex}`,
    true,
    state.mainMode,
    { ...splitAlignmentOptions, duplicateText, splitTextMode: state.splitTextMode, headIndex: mainIndex },
  );
  if (!pair) {
    if (!force && !duplicateText) {
      flashSplitAlignmentHint(
        assessSplitAlignment(main, state.mainOffset, splitMs, splitAlignmentOptions),
        { committed: false },
      );
    }
    return false;
  }
  if (!force && !duplicateText) flashSplitAlignmentHint(pair.alignment, { committed: true });
  const oldMainId = main.id;
  return MaweCommands.run(duplicateText ? '拆分字幕并保留原文' : '拆分字幕', (command) => {
    clearSelection({ commitCuePanel: false });
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([oldMainId], []);
    replaceSegmentWithSplit(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, mainIndex, pair);
    MaweMultiSubtitleCore.markMainSegmentsDirty([pair.left, pair.right]);
    rememberTemporaryVisibleSplitCues({ mainSegments: [pair.left, pair.right] });
    closeLinkedSplitModal();
    command.commit({ cueList: true });
    state.onAiSplitCommitted?.();
    selectOnly(mainIndex + 1);
    MaweSelection.lastClickedIdx = mainIndex + 1;
    MaweViewUpdates.invalidate({ preview: 'update' });
    flashSplitFeedback({
      index: mainIndex,
      track: 'main',
      splitMs,
      feedbackPoint: null,
      listFeedback: false,
    });

    // 弹窗提交的刀光位置由唤起来源决定：列表唤起留在列表，其余落在波形最终切点。
    MaweNinja.triggerNinjaSplitFeedback(MaweNinja.ninjaModalSplitPoint(state, splitMs, 'main'));
    flashSplitSuccess(successMessage);
    state.onQuickEditSplitComplete?.(mainIndex + 1);
    return true;
  }, { captureView: true });
}



  // 降级路径：副轨无法形成合法拆分时，只拆主轨并解除与副字幕的绑定。
export function commitLinkedSplitMainOnly(state, { duplicateText = false } = {}) {
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.mainIndex];
  if (!main) return false;
  let force = false;
  if (!state.mainTimingValid) {
    const mainForceCutMs = forceSplitCutForSegments([main], state.mainCutMs);
    if (!Number.isFinite(mainForceCutMs)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
      return false;
    }
    if (!state.forceSplitArmed) {
      state.forceSplitArmed = true;
      MaweHint.flashHint(forcedSplitRetryHint(), 'warning');
      return false;
    }
    force = true;
    state.cutMs = mainForceCutMs;
    state.mainCutMs = mainForceCutMs;
  }
  const committed = commitMainWaveformSplit(state, { force, duplicateText, successMessage: null });
  if (!committed) return false;
  MaweMultiSubtitleCore.markMultiSubtitleDirty();
  MaweHint.flashHint(MAWE_I18N.t('ui.the.secondary.subtitle.cannot.be.split.at.this.position'), 'warning');
  return true;
}



export function commitExtensionSplit(
  state,
  { force = false, duplicateText = false, successMessage = null } = {},
) {
  const track = MaweMultiSubtitleCore.getExtensionTrack(state.trackId);
  const extensionIndex = track?.segments?.findIndex((segment) => segment.id === state.extensionId) ?? -1;
  const extension = track?.segments?.[extensionIndex];
  if (!track || extensionIndex < 0 || !extension) return false;
  const splitMs = force
    ? forceSplitCutForSegments([extension], state.extensionCutMs)
    : state.extensionCutMs;
  if (!Number.isFinite(splitMs)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
    return false;
  }
  const splitAlignmentOptions = {
    preserveCutMs: force || Number.isFinite(state.fixedCutMs),
    forceCut: force,
  };
  const pair = buildSplitPair(
    extension,
    state.offset,
    splitMs,
    extension.id || `${track.id}-segment-${extensionIndex}`,
    true,
    state.extensionMode,
    { ...splitAlignmentOptions, duplicateText, splitTextMode: state.splitTextMode, headIndex: extensionIndex },
  );
  if (!pair) {
    if (!force && !duplicateText) {
      flashSplitAlignmentHint(
        assessSplitAlignment(extension, state.offset, splitMs, splitAlignmentOptions),
        { committed: false },
      );
    }
    return false;
  }
  if (!force && !duplicateText) flashSplitAlignmentHint(pair.alignment, { committed: true });

  const oldExtensionId = extension.id;
  const wasBound = Boolean(MaweMultiSubtitleCore.bindingForExtensionIndex(extensionIndex, track));
  return MaweCommands.run('拆分副字幕', (command) => {
    // 一对一绑定无法让一个主段同时指向拆出的两条副轨段；独立拆分后
    // 保留两条副字幕，但解除旧关系，等待用户按需要重新绑定。
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([], [oldExtensionId]);
    replaceSegmentWithSplit(track.segments, extensionIndex, pair);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    rememberTemporaryVisibleSplitCues({
      extensionSegments: [pair.left, pair.right],
      extensionTrackId: track.id,
    });
    closeLinkedSplitModal();
    clearSelection({ commitCuePanel: false });
    command.commit({ cueList: true });
    selectOnlyExtension(extensionIndex + 1);
    MaweSelection.lastClickedExtensionIdx = extensionIndex + 1;
    MaweViewUpdates.invalidate({ preview: 'update' });
    flashSplitFeedback({
      index: extensionIndex,
      track: 'extension',
      splitMs,
      feedbackPoint: null,
      listFeedback: false,
    });
    // 弹窗提交的刀光位置由唤起来源决定：列表唤起留在列表，其余落在波形最终切点。
    MaweNinja.triggerNinjaSplitFeedback(MaweNinja.ninjaModalSplitPoint(state, splitMs, 'extension'));
    flashSplitSuccess(
      successMessage || (wasBound
        ? '已独立拆分副字幕并解除原绑定'
        : '已按选择的断点拆分副字幕'),
    );
    state.onQuickEditSplitComplete?.(extensionIndex + 1);
    return true;
  }, { captureView: true });
}



export function confirmLinkedSplit({ duplicateText = false } = {}) {
  const state = pendingLinkedSplit;
  if (!state) return;
  if (state.onAiBeforeCommit && !state.onAiBeforeCommit()) {
    closeLinkedSplitModal();
    MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.changed.review.the.ai.suggestion.again'), 'warning');
    return;
  }
  const previewLane = state.kind === 'main' ? 'main' : 'extension';
  const previewOffset = state.kind === 'main' ? state.mainOffset : state.offset;
  if (state.splitMerge) {
    const target = !duplicateText && splitMergeLiveTarget(state);
    if (target && updateLinkedSplitPreview(previewOffset, previewLane)) commitSplitThenMerge(state, target);
    return;
  }
  const previewValid = updateLinkedSplitPreview(previewOffset, previewLane);
  let force = false;
  if (duplicateText && !state.duplicateTimingValid) {
    MaweHint.flashHint(MAWE_I18N.t('ui.one.side.would.be.shorter.than.100.ms.choose'), 'warning');
    return;
  }
  if (!previewValid && !duplicateText) {
    // 副轨救不回来而主轨可拆：降级为只拆主轨并解除绑定，主轨不被副轨阻塞。
    if (state.kind === 'linked' && state.mainOnlyFallbackEligible) {
      commitLinkedSplitMainOnly(state);
      return;
    }
    if (!state.textValid) {
      MaweHint.flashHint(MAWE_I18N.t('ui.this.break.position.cannot.split.both.subtitle.texts.into'), 'warning');
      return;
    }
    if (!state.forceEligible) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
      return;
    }
    if (!state.forceSplitArmed) {
      armForcedSplit(state);
      return;
    }
    force = true;
    state.cutMs = state.forceCutMs;
    state.mainCutMs = state.forceCutMs;
    state.extensionCutMs = state.forceCutMs;
  }
  if (state.kind === 'main') {
    commitMainWaveformSplit(state, {
      force,
      duplicateText,
      successMessage: duplicateText ? '已拆分主字幕并保留两侧原文' : undefined,
    });
    return;
  }
  if (state.kind === 'extension') {
    commitExtensionSplit(state, {
      force,
      duplicateText,
      successMessage: duplicateText ? '已拆分副字幕并保留两侧原文' : undefined,
    });
    return;
  }
  if (state.kind === 'overlay') {
    commitOverlaySplit(state, {
      force,
      duplicateText,
      successMessage: duplicateText ? '已拆分叠加字幕并保留两侧原文' : undefined,
    });
    return;
  }
  const track = MaweMultiSubtitleCore.getExtensionTrack(state.trackId);
  const mainIndex = state.mainIndex;
  const extensionIndex = track?.segments?.findIndex((segment) => segment.id === state.extensionId) ?? -1;
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIndex];
  const extension = track?.segments?.[extensionIndex];
  const sharedCutMs = Number(state.cutMs);
  if (!Number.isFinite(sharedCutMs)
      || sharedCutMs !== Number(state.mainCutMs)
      || sharedCutMs !== Number(state.extensionCutMs)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.both.subtitles.must.use.the.same.absolute.split.position'), 'warning');
    return;
  }
  const mainPair = buildSplitPair(
    main,
    state.mainOffset,
    sharedCutMs,
    main.id || `main-${mainIndex}`,
    true,
    state.mainMode,
    { preserveCutMs: true, forceCut: force, duplicateText, splitTextMode: state.splitTextMode, headIndex: mainIndex },
  );
  const extensionPair = buildSplitPair(
    extension,
    state.offset,
    sharedCutMs,
    extension.id || `extension-${extensionIndex}`,
    true,
    state.extensionMode,
    { preserveCutMs: true, forceCut: force, duplicateText, headIndex: extensionIndex },
  );
  if (!mainPair || !extensionPair || extensionIndex < 0) {
    // 前置时长检查已拦截常见不可拆场景；这里兜底提示，避免弹窗内按键完全无反应。
    MaweHint.flashHint(MAWE_I18N.t('ui.this.cut.point.cannot.split.both.subtitles.adjust.the'), 'warning');
    return;
  }
  if (!force && !duplicateText) {
    flashSplitAlignmentHint(mainPair.alignment, { committed: true });
    flashSplitAlignmentHint(extensionPair.alignment, { committed: true });
  }
  const oldMainId = main.id;
  const oldExtensionId = extension.id;
  return MaweCommands.run(duplicateText ? '联动拆分并保留原文' : '联动拆分字幕', (command) => {
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([oldMainId], [oldExtensionId]);
    replaceSegmentWithSplit(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, mainIndex, mainPair);
    if (track) replaceSegmentWithSplit(track.segments, extensionIndex, extensionPair);
    const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
    for (const [mainCue, secondaryCue] of [[mainPair.left, extensionPair.left], [mainPair.right, extensionPair.right]]) {
      multi.bindings.push(AsrEditorUtils.buildSubtitleBinding(mainCue, secondaryCue, track.id, null,
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).id, multi.bindings));
    }
    track.enabled = true;
    MaweMultiSubtitleCore.markMainSegmentsDirty([mainPair.left, mainPair.right]);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    rememberTemporaryVisibleSplitCues({
      mainSegments: [mainPair.left, mainPair.right],
      extensionSegments: [extensionPair.left, extensionPair.right],
      extensionTrackId: track.id,
    });
    closeLinkedSplitModal();
    clearSelection({ commitCuePanel: false });
    command.commit({ cueList: true });
    state.onAiSplitCommitted?.();
    selectOnly(mainIndex);
    MaweSelection.lastClickedIdx = mainIndex;
    MaweViewUpdates.invalidate({ preview: 'update' });
    flashSplitFeedback({
      index: mainIndex,
      track: 'main',
      splitMs: sharedCutMs,
      feedbackPoint: null,
      listFeedback: false,
    });
    flashSplitFeedback({
      index: extensionIndex,
      track: 'extension',
      splitMs: sharedCutMs,
      feedbackPoint: null,
      listFeedback: false,
    });
    // 联动拆分刀光位置由唤起来源决定：列表唤起留在列表，其余落在主轨波形切点。
    MaweNinja.triggerNinjaSplitFeedback(MaweNinja.ninjaModalSplitPoint(state, sharedCutMs, 'main'));
    flashSplitSuccess(
      duplicateText
        ? '已按同一绝对时间切点联动拆分，并保留两侧原文'
        : '已按同一绝对时间切点联动拆分',
    );
    state.onQuickEditSplitComplete?.(mainIndex + 1);
  }, { captureView: true });
}



  // explicit（显式光标模式）：波形来源的拆分不再激活行内编辑，由调用方直接
  // 给定 idx 与文字切点 cursorOffset；拆分主体（parts、符号补齐、items、提交
  // 命令流）与编辑态路径完全共用，仅跳过 editingState 与 DOM selection 的读写。
  // <100ms 首次被拒时通过 onForcedSplitArmed 把强制拆分 armed 交还调用方外置，
  // 而不是寄存在 editingState 上。
export function splitAtCursor(
  feedbackPoint = null,
  { listFeedback = true, cueListAnchor: suppliedCueListAnchor = null, splitTextMode = null, explicit = null } = {},
) {
  const explicitSplit = explicit && typeof explicit === 'object' ? explicit : null;
  if (!explicitSplit && !MaweInlineEdit.editingState) return false;
  const force = explicitSplit
    ? explicitSplit.force === true
    : MaweInlineEdit.editingState.forceSplitArmed === true;
  // 渐进拆分：前半句保留左半，后半句保留整句原文；复制拆分：两侧都是整句原文。
  const progressiveSplit = splitTextMode === 'progressive';
  const duplicateSplit = splitTextMode === 'duplicate';
  const el = explicitSplit ? null : MaweInlineEdit.editingState.el;
  const idx = explicitSplit ? explicitSplit.idx : MaweInlineEdit.editingState.idx;
  const textEl = explicitSplit ? null : MaweInlineEdit.editingState.textEl;
  let cursorOffset;
  let fullText;
  let ninjaFeedbackPoint;
  if (explicitSplit) {
    cursorOffset = explicitSplit.cursorOffset;
    ninjaFeedbackPoint = feedbackPoint;
  } else {
    const sel = window.getSelection();
    if (!sel.rangeCount) {
      finishEdit(false);
      return false;
    }
    const range = sel.getRangeAt(0);
    const preRange = range.cloneRange();
    preRange.selectNodeContents(textEl);
    preRange.setEnd(range.startContainer, range.startOffset);
    cursorOffset = preRange.toString().length;
    fullText = textEl.innerText.replace(/\r\n?/g, '\n');
    ninjaFeedbackPoint = feedbackPoint || MaweNinja.ninjaSplitPointFromRange(
      range, textEl, cursorOffset, fullText.length,
    );
  }
  const seg = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx];
  if (explicitSplit) {
    // 波形路径没有编辑 DOM，全文以工程数据为准（与刚进入编辑态时一致）。
    fullText = String(seg?.text || '');
  }

  if (MaweMultiSubtitleCore.multiSubtitleVisible() && MaweMultiSubtitleCore.bindingForMainIndex(idx)) {
    if (!explicitSplit) finishEdit(false);
    pendingLinkedSplit = linkedSplitState(idx, {
      mainOffset: cursorOffset,
      feedbackPoint: ninjaFeedbackPoint,
      ninjaFromList: true,
      splitTextMode,
    });
    if (!pendingLinkedSplit) return;
    MaweDom.multiSubtitleSplitModal?.classList.add('show');
    renderLinkedSplitText(pendingLinkedSplit);
    return;
  }

  if (cursorOffset <= 0 || cursorOffset >= fullText.length) {
    if (!explicitSplit) finishEdit(false);
    MaweHint.flashHint(MAWE_I18N.t('ui.place.the.cursor.between.words.to.split'), 'invalid');
    return false;
  }

  let parts = {
    left: AsrEditorUtils.applySplitEdgeTrim(fullText.slice(0, cursorOffset), 'end'),
    right: AsrEditorUtils.applySplitEdgeTrim(fullText.slice(cursorOffset), 'start'),
    offset: cursorOffset,
  };
  // splitStyledTextParts 只做刀点吸附（不切碎符号）；跨刀点断对的文本补齐
  // 由 completeSplitMassPairs 兜底（复验失败回退字面），items 同步在下方。
  // 渐进拆分同样按原始两段补齐（左段成为完整独立句），见 buildSplitPair。
  let massCompletion = null;
  let styledClosures = null;
  if (!duplicateSplit) {
    parts = splitStyledTextParts(fullText, parts, currentSplitStyleSettings());
    // styled 的返回值携带两端点闭符号串，供 items 层同步（同 buildSplitPair）。
    styledClosures = parts;
    if (parts) {
      massCompletion = AsrEditorUtils.completeSplitMassPairs(
        parts.left, parts.right, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
      );
      parts.left = massCompletion.left;
      parts.right = massCompletion.right;
    }
  }
  let leftText = parts?.left || '';
  let rightText = parts?.right || '';
  const splitOffset = parts?.offset ?? cursorOffset;
  if (duplicateSplit) {
    // 复制拆分：两侧都保留整句原文。
    leftText = fullText;
    rightText = fullText;
  } else if (progressiveSplit) {
    // 渐进拆分：前半句仍是左半，后半句保留整句原文（含被拆走的前缀）。
    rightText = fullText;
  }
  if (!leftText || !rightText) {
    if (!explicitSplit) finishEdit(false);
    MaweHint.flashHint(MAWE_I18N.t('ui.one.part.would.be.empty.the.split.was.canceled'), 'warning');
    return false;
  }

  // 原字幕总时长不足 200ms 时，无法在原时间范围内让两侧都达到 100ms；
  // 这和“切点靠边、可通过再次按键强制钳制”的情况不同。
  if (seg.end - seg.start < 200) {
    if (!explicitSplit) finishEdit(false);
    MaweHint.flashHint(MAWE_I18N.t('ui.subtitles.shorter.than.200.ms.cannot.be.split'), 'warning');
    return false;
  }

  let itemSplit = splitItemsAtChar({ ...seg, text: fullText }, splitOffset);
  let splitMs = itemSplit.splitMs;
  if (!itemSplit.hasItems || !Number.isFinite(splitMs)) {
    const tokens = splitStyleTokens(fullText, currentSplitStyleSettings());
    const ratio = splitVisibleLength(fullText, 0, splitOffset, tokens)
      / Math.max(1, splitVisibleLength(fullText, 0, fullText.length, tokens));
    const t = seg.start + (seg.end - seg.start) * ratio;
    // 无词级时间码时按光标位置拆分；第一次按键仍保留原始切点，
    // 只有第二次强制拆分才把它钳制到两侧各 100ms 的安全范围。
    splitMs = Math.round(t);
  }
  // 普通拆分沿用词级 items 的非对称边界，以保留真实静音；渐进/复制拆分
  // 必须共享 splitMs，避免两条视觉字幕之间闪空。items 时间仍是原媒体时间，
  // 不因 right.start 左移而平移或重算。
  let leftEnd = splitMs;
  let rightStart = splitMs;
  const resolveSplitBounds = () => {
    let leftEndMs = Number.isFinite(splitMs) ? splitMs : null;
    let rightStartMs = leftEndMs;
    if (!progressiveSplit && !duplicateSplit && itemSplit && itemSplit.hasItems && Number.isFinite(splitMs)
        && Number.isFinite(itemSplit.leftEndMs)) {
      leftEndMs = itemSplit.leftEndMs;
      rightStartMs = Number.isFinite(itemSplit.rightStartMs)
        ? itemSplit.rightStartMs : leftEndMs;
    }
    leftEnd = leftEndMs ?? NaN;
    rightStart = rightStartMs ?? NaN;
  };
  resolveSplitBounds();
  const timingValid = Number.isFinite(leftEnd) && Number.isFinite(rightStart)
    && leftEnd - seg.start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
    && seg.end - rightStart >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS;
  if (!timingValid && !force) {
    if (explicitSplit) {
      // 显式模式没有 editingState 可寄存 armed，交由调用方外置记录。
      explicitSplit.onForcedSplitArmed?.(Number.isFinite(splitMs) ? splitMs : null);
    } else {
      MaweInlineEdit.editingState.forceSplitArmed = true;
    }
    MaweHint.flashHint(forcedSplitRetryHint(Boolean(explicitSplit)), 'warning');
    return false;
  }
  if (force) {
    const forcedCut = forceSplitCutForSegments([seg], splitMs);
    if (!Number.isFinite(forcedCut)) {
      if (!explicitSplit) finishEdit(false);
      MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both.2'), 'warning');
      return false;
    }
    splitMs = forcedCut;
    itemSplit = splitItemsAtChar(
      { ...seg, text: fullText },
      splitOffset,
      splitMs,
      { preserveCutMs: true, forceCut: true },
    );
    resolveSplitBounds();
    if (Number.isFinite(forcedCut)) {
      // 强制拆分承诺两侧各 >= 100ms：当自然词边界使某一侧过短
      // （如最后一个词紧贴字幕末尾）时，该侧退回用户确认的强制切点，
      // 另一侧保留非对称自然边界。
      if (!Number.isFinite(leftEnd) || leftEnd - seg.start < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS) {
        leftEnd = forcedCut;
      }
      if (!Number.isFinite(rightStart) || seg.end - rightStart < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS) {
        rightStart = forcedCut;
      }
      if (rightStart < leftEnd) rightStart = leftEnd;
    }
  }
  // 字幕列表手工拆分允许用户指定任意字符位置，但时间码必须落在实际 item
  // 的安全范围内；当切点在 item 内时，splitItemsAtChar 已为两侧生成 item 副本。
  // 左右边界已在上文（含强制重试的降级调和）结算完毕，这里直接消费。
  // items 层追加符号 = styled 端点闭符号 + 补齐符号（顺序与最终文本一致）；
  // 与 buildSplitPair 相同，仅守恒形态且无 display edits 时才落到 items。
  const itemsFollowText = Array.isArray(seg?.items)
    && seg.items.map((item) => String(item?.text || '')).join('') === fullText
    && !styledClosures?.displayEdits;
  const styledLeftAppend = itemsFollowText ? (styledClosures?.leftClosures || '') : '';
  const styledRightPrepend = itemsFollowText ? (styledClosures?.rightClosures || '') : '';
  const leftAppend = `${styledLeftAppend}${itemsFollowText ? (massCompletion?.leftAppend || '') : ''}`;
  // 渐进拆分的右段是整句原文，边界 item 不再补任何符号（补齐只属于左段）。
  const rightPrepend = progressiveSplit ? ''
    : `${itemsFollowText ? (massCompletion?.rightPrepend || '') : ''}${styledRightPrepend}`;
  const leftItemsClean = AsrEditorUtils.appendMassMarkersToLastItem(cleanSplitItems(itemSplit.leftItems, 'left'), leftAppend);
  const rightItemsClean = AsrEditorUtils.prependMassMarkersToFirstItem(cleanSplitItems(itemSplit.rightItems, 'right'), rightPrepend);
  // 复制拆分两侧都是全文，逐词时间码再也对不上文本，清空两侧 items；
  // 渐进拆分后半句虽然带上复制来的前缀，但后半区间的 items 仍有效，保留。
  const leftItemsFinal = duplicateSplit ? [] : leftItemsClean;
  const rightItemsFinal = duplicateSplit ? [] : rightItemsClean;

  const { left: leftSeg, right: rightSeg } = createSplitSegments(seg, {
    idBase: seg.id || `main-${idx}`, headIndex: idx,
    leftText, rightText, leftEnd, rightStart,
    leftItems: leftItemsFinal, rightItems: rightItemsFinal,
  });

  // renderAll() 会重建整张字幕列表。content-visibility 会在重建后先用估算
  // 行高占位，再为视口附近的行回填真实高度；只保存 scrollTop 无法阻止
  // 当前字幕被累计行高误差顶走。列表来源的拆分因此保存原行的屏幕位置，
  // 重绘后再用左半段恢复这个视觉锚点。
  const cueListAnchor = listFeedback
    ? suppliedCueListAnchor || captureCueListVisualAnchor(el)
    : null;

  if (explicitSplit) {
    // 波形来源没有行内编辑态需要收尾；列表/编辑区来源照旧摘除 contenteditable。
  } else {
    textEl.removeAttribute('contenteditable');
    el.classList.remove('editing');
    MaweInlineEdit.editingState = null;
  }

  // 拆分会改变 idx；先在任何写入前保存完整快照，再静默清选中，等列表
  // 和波形块覆盖层一次性更新后再选中后半段。这样撤销会恢复原 item 时间。
  return MaweCommands.run(
    duplicateSplit ? '复制拆分字幕' : progressiveSplit ? '渐进拆分字幕' : '拆分字幕',
    (command) => {
    clearSelection({ silent: true });
    // 关闭多字幕模式时，绑定关系仍保存在工程中；拆分主轨后旧 ID 不再存在，
    // 只移除这条关系，保留隐藏的副字幕供用户重新绑定。
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([seg.id], []);
    replaceSegmentWithSplit(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, idx, { left: leftSeg, right: rightSeg });

    rememberTemporaryVisibleSplitCues({ mainSegments: [leftSeg, rightSeg] });
    command.commit({ cueList: true, cueListAnchor });
    selectOnly(idx + 1);
    // 拆分后后半段是新的视觉选中项，也必须成为 Shift+点击的范围锚点。
    MaweSelection.lastClickedIdx = idx + 1;
    // 列表来源（B 键悬停等）沿用列表光标坐标；编辑区 Ctrl+Enter 等其余来源
    // 统一回退到波形区实际切点位置，波形上找不到时才用编辑区文字坐标。
    MaweNinja.triggerNinjaSplitFeedback(
      (listFeedback ? (feedbackPoint || ninjaFeedbackPoint) : null)
        || MaweCoreState.waveformEditor?.getSplitPointAtTime?.(splitMs, 'main')
        || ninjaFeedbackPoint,
    );
    MaweViewUpdates.invalidate({ preview: 'update' });
    flashSplitFeedback({
      index: idx,
      track: 'main',
      splitMs,
      feedbackPoint: listFeedback ? (feedbackPoint || ninjaFeedbackPoint) : null,
      listFeedback,
    });
    return true;
  }, { captureView: true });
}



export function flashCueSplitAt(idx, clientX, track = 'main') {
  if (!Number.isFinite(clientX)) return false;
  const cue = track === 'extension'
    ? MaweCoreState.container.querySelector(
      `.multi-cue-column.extension[data-ext-idx="${idx}"], .cue[data-ext-idx="${idx}"]`,
    )
    : MaweCoreState.container.querySelector(
      `.multi-cue-column.main[data-main-idx="${idx}"], .cue[data-idx="${idx}"]`,
    );
  if (!cue) return false;
  const rect = cue.getBoundingClientRect();
  const marker = document.createElement('span');
  marker.className = 'cue-split-flash';
  // .cue 的绝对定位子元素以 padding box 为坐标原点；rect.left 是 border box，
  // 还要扣掉左边的 3px 状态边框，否则光条会向右压进字形。
  marker.style.left = `${Math.max(0, Math.min(rect.width, clientX - rect.left - cue.clientLeft))}px`;
  cue.appendChild(marker);
  // 先触发布局，再加动画类，确保连续拆分时每个光条都能独立播放。
  void marker.offsetWidth;
  marker.classList.add('is-active');
  let removed = false;
  let timer = 0;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    if (timer) window.clearTimeout(timer);
    marker.remove();
  };
  marker.addEventListener('animationend', cleanup, { once: true });
  timer = window.setTimeout(cleanup, 800);
  return true;
}



  // 拆分来源可能是字幕列表、当前编辑区或弹窗；只有列表来源有可靠的列表坐标，
  // 其它来源统一回退到波形时间位置。波形反馈只创建一个短暂标记，不参与播放帧刷新。
  /** @param {{index?: number, track?: string, splitMs?: number, feedbackPoint?: {clientX: number}, listFeedback?: boolean}} [options] */
export function flashSplitFeedback({ index, track = 'main', splitMs, feedbackPoint = null, listFeedback = false } = {}) {
  const timeMs = Number(splitMs);
  const hasListMarker = listFeedback
    && Number.isFinite(feedbackPoint?.clientX)
    && flashCueSplitAt(index, feedbackPoint.clientX, track);
  if (!hasListMarker && Number.isFinite(timeMs)) {
    MaweCoreState.waveformEditor?.flashSplitAtTime?.(timeMs, track);
  }
}

function fallbackSplitOffset(text, requestedOffset = null) {
  const length = String(text || '').length;
  if (!length) return null;
  if (length <= 1) return 0;
  const requested = Number.isFinite(Number(requestedOffset))
    ? Math.round(Number(requestedOffset)) : Math.floor(length / 2);
  return Math.max(1, Math.min(length - 1, requested));
}

function splitOffsetNearTimeForModal(segment, timeMs, splitMode) {
  const offset = splitOffsetNearTime(segment, timeMs, splitMode);
  if (Number.isInteger(offset)) return offset;
  const start = Number(segment?.start);
  const end = Number(segment?.end);
  const time = Number(timeMs);
  const ratio = Number.isFinite(start) && Number.isFinite(end) && end > start && Number.isFinite(time)
    ? (time - start) / (end - start) : 0.5;
  return fallbackSplitOffset(segment?.text, ratio * String(segment?.text || '').length);
}

function splitOffsetNearTextPositionForModal(text, offset, splitMode) {
  const legalOffsets = AsrEditorUtils.subtitleSplitOffsets(text || '', splitMode);
  const requested = Math.max(0, Math.min(String(text || '').length, Math.round(Number(offset) || 0)));
  if (legalOffsets.length) {
    return legalOffsets.reduce((best, candidate) => (
      Math.abs(candidate - requested) < Math.abs(best - requested) ? candidate : best
    ), legalOffsets[0]);
  }
  return fallbackSplitOffset(text, requested);
}

  // 拆分对齐的兜底提示（修复③）：文本与词时间戳脱钩、且切分边界明显偏离
  // 下刀位置时给出警告，杜绝「字拆对、时拆错」的静默错拆与静默失败。强制
  // 拆分（force）会刻意把切点移出词边界，不适用本提示。
function flashSplitAlignmentHint(alignment, { committed = true } = {}) {
  if (!alignment?.broken) return;
  const drift = Number(alignment.driftMs);
  if (!Number.isFinite(drift) || drift <= SPLIT_ALIGNMENT_DRIFT_WARN_MS) return;
  const message = committed
    ? MAWE_I18N.t('editor.split.drift', Math.round(drift))
    : MAWE_I18N.t('editor.split.failedDrift', Math.round(drift));
  MaweHint.flashHint(message, 'warning');
}

  // 拆分失败路径上拿不到 pair，用相同入参重新评估一次对齐质量（纯计算）。
function assessSplitAlignment(segment, offset, cutMs, options = {}) {
  const itemParts = splitItemsAtChar(segment, offset, cutMs, options);
  return {
    ...(itemParts.alignment || { total: 0, aligned: 0, broken: false }),
    driftMs: AsrEditorUtils.splitAlignmentDriftMs(itemParts.leftEndMs, itemParts.rightStartMs, cutMs),
  };
}

  // 拆分弹窗状态对应的轨：叠加轨拆分复用副轨弹窗机制，但轨解析走叠加轨。
function splitStateTrack(state) {
  if (state?.kind === 'overlay') return getOverlayTrack();
  return MaweMultiSubtitleCore.getExtensionTrack(state?.trackId);
}

function splitTimingIsValid(segment, cutMs) {
  const start = Number(segment?.start);
  const end = Number(segment?.end);
  const cut = Number(cutMs);
  return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(cut)
    && end - start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2
    && cut - start >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS
    && end - cut >= MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS;
}

function duplicateSplitTimingIsValid(state) {
  if (!state) return false;
  if (state.kind === 'main') {
    return splitTimingIsValid(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.mainIndex], state.mainCutMs);
  }
  const track = splitStateTrack(state);
  if (state.kind === 'extension' || state.kind === 'overlay') {
    return splitTimingIsValid(
      MaweMultiSubtitleCore.extensionSegmentById(state.extensionId, track),
      state.extensionCutMs,
    );
  }
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.mainIndex];
  const extension = MaweMultiSubtitleCore.extensionSegmentById(state.extensionId, track);
  return splitTimingIsValid(main, state.mainCutMs)
    && splitTimingIsValid(extension, state.extensionCutMs);
}

  // 叠加轨拆分：复用副轨的独立拆分弹窗机制（单 lane、无主副联动），
  // 但组引用（颜色/表情包）按主轨拆分规则在叠加轨数组内维护。
export function openOverlaySplitModal(index, timeMs, initial = {}) {
  const track = getOverlayTrack();
  const segment = track?.segments?.[index];
  if (!segment) return false;
  if (segment.end - segment.start < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS * 2) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.overlay.subtitle.is.shorter.than.200.ms.and'), 'warning');
    return false;
  }
  const state = extensionOnlySplitState(index, track, { timeMs, ...initial });
  if (!state) {
    MaweHint.flashHint(MAWE_I18N.t('ui.this.overlay.subtitle.has.no.usable.text.boundary'), 'invalid');
    return false;
  }
  state.kind = 'overlay';
  state.feedbackPoint = state.feedbackPoint
    || MaweCoreState.waveformEditor?.getSplitPointAtTime?.(timeMs, 'extension') || null;
  pendingLinkedSplit = state;
  MaweDom.multiSubtitleSplitModal?.classList.add('show');
  renderLinkedSplitText(state);
  return true;
}

function commitOverlaySplit(
  state,
  {
    force = false,
    duplicateText = false,
    successMessage = '已按选择的断点拆分叠加字幕',
  } = {},
) {
  const track = getOverlayTrack();
  const overlayIndex = track?.segments?.findIndex((segment) => segment.id === state.extensionId) ?? -1;
  const segment = track?.segments?.[overlayIndex];
  if (!track || overlayIndex < 0 || !segment) return false;
  const splitMs = force
    ? forceSplitCutForSegments([segment], state.extensionCutMs)
    : state.extensionCutMs;
  if (!Number.isFinite(splitMs)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.subtitle.is.shorter.than.200.ms.so.both'), 'warning');
    return false;
  }
  const splitAlignmentOptions = {
    preserveCutMs: force || Number.isFinite(state.fixedCutMs),
    forceCut: force,
  };
  const pair = buildSplitPair(
    segment,
    state.offset,
    splitMs,
    segment.id || `overlay-${overlayIndex}`,
    true,
    state.extensionMode,
    { ...splitAlignmentOptions, duplicateText, splitTextMode: state.splitTextMode, headIndex: overlayIndex },
  );
  if (!pair) {
    if (!force && !duplicateText) {
      flashSplitAlignmentHint(
        assessSplitAlignment(segment, state.offset, splitMs, splitAlignmentOptions),
        { committed: false },
      );
    }
    return false;
  }
  if (!force && !duplicateText) flashSplitAlignmentHint(pair.alignment, { committed: true });
  return MaweCommands.run(duplicateText ? '拆分叠加字幕并保留原文' : '拆分叠加字幕', (command) => {
    clearSelection({ commitCuePanel: false });
    replaceSegmentWithSplit(track.segments, overlayIndex, pair);
    track._dirty = true;
    closeLinkedSplitModal();
    clearSelection({ commitCuePanel: false });
    command.commit({ cueList: true });
    MaweState.selection.clear('overlay');
    MaweState.selection.add('overlay', overlayIndex + 1);
    MaweState.selection.overlayAnchor = overlayIndex + 1;
    setCuePanelTarget('overlay', overlayIndex + 1);
    MaweViewUpdates.invalidate({ preview: 'update' });
    flashSplitFeedback({
      index: overlayIndex,
      track: 'overlay',
      splitMs,
      feedbackPoint: null,
      listFeedback: false,
    });
    MaweNinja.triggerNinjaSplitFeedback(MaweNinja.ninjaModalSplitPoint(state, splitMs, 'overlay'));
    flashSplitSuccess(successMessage);
    state.onQuickEditSplitComplete?.(overlayIndex + 1);
    return true;
  }, { captureView: true });
}

export const MaweSplitCore = {
  openOverlaySplitModal,
  openSplitThenMerge,
  splitMergeTarget,
  get pendingLinkedSplit() { return pendingLinkedSplit; },
  set pendingLinkedSplit(v) { pendingLinkedSplit = v; },
  splitTimeForTextOffset,
  shouldUseMainSplitTimestamps,
  notifyMainSplitTimestampFallback,
  splitOffsetNearTime,
  splitOffsetNearTextPosition,
  cleanSplitItems,
  forceSplitCutForSegments,
  forcedSplitRetryHint,
  armForcedSplit,
  splitItemsAtChar,
  splitStyledTextParts,
  buildSplitPair,
  replaceSegmentWithSplit,
  linkedSplitState,
  mainWaveformSplitState,
  extensionOnlySplitState,
  splitLaneElements,
  splitLaneLocked,
  splitLaneUsesMainTimestamp,
  splitLaneKeyboardInteractive,
  splitLaneSegment,
  stepSplitLaneOffset,
  SPLIT_LANE_LINE_TOLERANCE_PX,
  splitLaneGapLines,
  verticalSplitLaneOffset,
  splitKeyboardActiveLane,
  splitLaneVisible,
  focusSplitLane,
  splitKeyboardSwitchLane,
  toggleSplitLaneKeyboardLock,
  flashSplitLaneBlockedFeedback,
  syncLinkedSplitTime,
  splitCutTime,
  setSplitPreviewLine,
  updateSplitLaneVisual,
  renderSplitLane,
  renderLinkedSplitText,
  updateLinkedSplitLockVisual,
  isSplitAutoSubmitEnabled,
  splitAutoSubmitReady,
  maybeAutoSubmitLinkedSplit,
  splitCutSourceHint,
  renderSplitMeta,
  updateLinkedSplitPreview,
  closeLinkedSplitModal,
  openMainWaveformSplitModal,
  openExtensionSplitModal,
  commitMainWaveformSplit,
  commitLinkedSplitMainOnly,
  commitExtensionSplit,
  confirmLinkedSplit,
  splitAtCursor,
  flashCueSplitAt,
  flashSplitFeedback
};
Object.freeze(MaweSplitCore);
