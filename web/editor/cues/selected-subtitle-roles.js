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
    if (binding.track_id !== track.id) continue;
    const mains = binding.main_segment_ids.map((id) => mainById.get(id));
    const subs = binding.extension_segment_ids.map((id) => secondaryById.get(id));
    for (const cue of [...mains, ...subs]) {
      if (seen.has(cue)) ambiguous.add(cue);
      seen.add(cue);
    }
    if (mains.length !== 1 || subs.length !== 1 || !mains[0] || !subs[0]) continue;
    if (selected.has(mains[0]) || selected.has(subs[0])) {
      candidates.push({ binding, primary: mains[0], secondary: subs[0] });
    }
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

// 组引用是轨道内的下标。以源 head 身份重组各个连续片段，切掉 head 时提升首个遗留成员。
function rebuildGroups(rows, field) {
  const ref = field + '_ref';
  let head = -1;
  let previous;
  rows.forEach(({ cue, color, sticker }, index) => {
    const source = field === 'color' ? color : sticker;
    if (!source) {
      previous = null;
      return;
    }
    if (previous !== source) {
      head = index;
      cue[field] = { ...source, start: cue.start, end: cue.end };
      if (cue[ref]) cue[ref] = null;
    } else {
      rows[head].cue[field].end = cue.end;
      cue[ref] = { ...cue[ref], headIdx: head };
    }
    previous = source;
  });
}

function movedTrack(retained, incoming, colors, stickers, primarySlots = new Map()) {
  const ids = new Set(retained.map((cue) => cue.id));
  const moved = new Map();
  const rows = [...retained, ...incoming].map((source) => {
    const cue = { ...source };
    if (incoming.has(source)) {
      // ID 只保证在原轨内唯一。不得改名留在目标轨上的字幕。
      let suffix = 1;
      while (ids.has(cue.id)) cue.id = source.id + '-moved-' + suffix++;
      ids.add(cue.id);
      moved.set(source, cue.id);
    }
    const slot = primarySlots.get(source);
    if (slot) {
      if (slot.sticker_ref) cue.sticker_ref = { ...slot.sticker_ref };
    } else if (incoming.has(source) && stickers.has(source)) {
      delete cue.sticker;
      delete cue.sticker_ref;
    }
    return { cue, color: colors.get(source), sticker: stickers.get(slot || (!incoming.has(source) && source)) };
  });
  rows.sort((a, b) => a.cue.start - b.cue.start);
  rebuildGroups(rows, 'color');
  rebuildGroups(rows, 'sticker');
  return { segments: rows.map(({ cue }) => cue), moved };
}

function groupSources(segments, field) {
  return segments.map((cue) => [cue, cue[field] || segments[cue[field + '_ref']?.headIdx]?.[field]]);
}

function planRoles(main, track, bindings, pairs, kind, cues) {
  const toMain = new Set(kind === 'promote' ? cues : kind === 'swap' ? pairs.map(({ secondary }) => secondary) : []);
  const toSecondary = new Set(kind === 'demote' ? cues : kind === 'swap' ? pairs.map(({ primary }) => primary) : []);
  const remainingMain = main.filter((cue) => !toSecondary.has(cue));
  const remainingSecondary = track.segments.filter((cue) => !toMain.has(cue));
  const mainHits = collisions(remainingMain, toMain);
  const secondaryHits = collisions(remainingSecondary, toSecondary);
  if (!mainHits || !secondaryHits || (kind === 'swap' && (mainHits.size || secondaryHits.size))) return null;
  const colors = new Map([...groupSources(main, 'color'), ...groupSources(track.segments, 'color')]);
  const stickers = new Map(groupSources(main, 'sticker'));
  const slots = new Map(kind === 'swap' ? pairs.map(({ primary, secondary }) => [secondary, primary]) : []);
  const nextMain = movedTrack(remainingMain.filter((cue) => !mainHits.has(cue)), toMain, colors, stickers, slots);
  const nextSecondary = movedTrack(remainingSecondary.filter((cue) => !secondaryHits.has(cue)), toSecondary, colors, stickers);
  const swapped = new Map();
  if (kind === 'swap') {
    for (const { binding, primary, secondary } of pairs) {
      swapped.set(binding, { ...binding, main_segment_ids: [nextMain.moved.get(secondary)],
        extension_segment_ids: [nextSecondary.moved.get(primary)] });
    }
  }
  const removedMain = new Set([...mainHits, ...(kind === 'demote' ? cues : [])].map((cue) => cue.id));
  const removedSecondary = new Set([...secondaryHits, ...(kind === 'promote' ? cues : [])].map((cue) => cue.id));
  const nextBindings = bindings.filter((binding) =>
    !binding.main_segment_ids.some((id) => removedMain.has(id))
    && !binding.extension_segment_ids.some((id) => removedSecondary.has(id))
  ).map((binding) => swapped.get(binding) || binding);
  return {
    main: nextMain.segments, secondary: nextSecondary.segments, bindings: nextBindings,
    overwritten: mainHits.size + secondaryHits.size,
    detached: bindings.length - nextBindings.length,
    droppedStickers: kind === 'demote' ? cues.filter((cue) => cue.sticker || cue.sticker_ref).length : 0,
    inactiveScale: kind === 'demote' ? cues.filter((cue) => Number.isFinite(cue.assOverride?.scale) && cue.assOverride.scale !== 1).length : 0,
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
          || item.start < end || item.end <= item.start || item.end > primary.end) return null;
      items.push(i === 0 && cue === secondary && left ? { ...item, text: '\n' + item.text } : item);
      end = item.end;
    }
  }
  return items.length ? items : null;
}

function canJoinLiteralLines(left, right, joined) {
  if (!left || !right) return true;
  const utils = window.AsrEditorUtils;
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
    if (Boolean(primary.disabled) !== Boolean(secondary.disabled)) return { reason: 'visibility' };
    const left = typeof primary.text === 'string' ? primary.text : '';
    const right = typeof secondary.text === 'string' ? secondary.text : '';
    const text = [left, right].filter(Boolean).join('\n');
    if (!canJoinLiteralLines(left, right, text)) return { reason: 'format' };
    const items = mergeWordItems(primary, secondary, left, right);
    if (items?.length !== (primary.items?.length || 0) + (secondary.items?.length || 0)
        && (primary.items?.length || secondary.items?.length)) lostWordTiming++;
    replacements.set(primary, { ...primary, text, items });
  }
  return {
    main: main.map((cue) => replacements.get(cue) || cue),
    lostWordTiming,
    secondary: movedTrack(track.segments.filter((cue) => !removedCues.has(cue)), new Set(),
      new Map(groupSources(track.segments, 'color')), new Map()).segments,
    bindings: bindings.filter((binding) => !removedBindings.has(binding)),
    overwritten: 0,
  };
}

const local = (zh, en) => window.MAWE_I18N.language === 'en' ? en : zh;

function selectionKey() {
  return JSON.stringify([[...MaweSelection.selectedIdxs], [...MaweSelection.selectedExtensionIdxs]]);
}

export function appendSubtitleRoleActions(mainIndices, secondaryIndices, track, source, addSep) {
  if (!track || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
  const project = MaweBoot.DATA;
  const multi = project.multi_subtitle;
  if (multi.tracks.length !== 1 || multi.tracks[0] !== track) return;
  const main = project.segments;
  const secondary = track.segments;
  const pairs = boundPairs(main, track, multi.bindings, mainIndices, secondaryIndices);
  const selected = selectionKey();
  const epoch = MaweState.getProjectDirtyEpoch();
  const current = () => project === MaweBoot.DATA && main === project.segments && multi === project.multi_subtitle
    && multi.enabled && track === multi.tracks[0] && secondary === track.segments
    && epoch === MaweState.getProjectDirtyEpoch() && selected === selectionKey();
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
      MaweCuePanel.commitCuePanelEdit();
      if (!current()) return stale();
      const plan = kind === 'merge'
        ? planPairMerge(main, track, multi.bindings, pairs)
        : planRoles(main, track, multi.bindings, pairs, kind, cues);
      if (!plan) return MaweHint.flashHint(local('换轨后字幕会重叠，请先调整时间范围',
        'The move would overlap other cues. Adjust timing first.'), 'warning');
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
        if (plan.droppedStickers) warning.push(local(
          '副字幕不支持表情包，' + plan.droppedStickers + ' 条字幕上的表情包将移除。',
          'Secondary cues do not support stickers. Stickers on ' + plan.droppedStickers + ' cue(s) will be removed.'
        ));
        if (plan.inactiveScale) warning.push(local(
          '副字幕上的独立缩放不会生效；以后转回主字幕会恢复。',
          'Per-cue scaling will not apply on the secondary track, but will be restored if the cues return to the primary track.'
        ));
        // Along with overlaps, confirm any deactivation/loss of primary-only metadata.
        // A simple bound move still detaches its old relation without treating it as a replacement.
        if ((n || plan.droppedStickers || plan.inactiveScale)
            && !window.confirm(warning.join(window.MAWE_I18N.language === 'en' ? ' ' : '') + local('确定继续？', ' Continue?'))) return;
      }
      if (!current()) return stale();
      MaweCommands.run(label, (command) => {
        if (!current()) return stale();
        main.length = 0;
        for (const cue of plan.main) main.push(cue);
        track.segments = plan.secondary;
        multi.bindings = plan.bindings;
        MaweMultiSubtitleCore.syncBindingOffsets();
        MaweMultiSubtitleCore.markMainSegmentsDirty(main);
        MaweMultiSubtitleCore.markMultiSubtitleDirty();
        MaweSelection.clearSelection({ silent: true, commitCuePanel: false });
        MaweState.selection.mainAnchor = MaweState.selection.extensionAnchor = -1;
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
