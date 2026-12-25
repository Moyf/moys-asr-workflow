/* Fixed offline adapter. No file path access; only text edits to snapshot-owned IDs. */
export const translationReview = (() => {
  'use strict';
  function compose(entry, text, packet) {
    if (packet.mode !== 'bilingual' || !entry.source.trim()) return text;
    if (!text.trim() || entry.source.trim() === text.trim()) return entry.source;
    return packet.translationFirst ? `${text}\n${entry.source}` : `${entry.source}\n${text}`;
  }
  function projectTracks(project) {
    if (project?.schema !== 'moy.asr.project.v2' || !Array.isArray(project.tracks)
        || ['segments', 'multi_subtitle', 'overlay_track'].some(key => Object.hasOwn(project, key))) throw new Error('工程格式无效。');
    const trackIds = new Set(), cueIds = new Set();
    let mainCount = 0, overlayCount = 0, secondaryCount = 0;
    for (const track of project.tracks) {
      if (typeof track?.id !== 'string' || !track.id || trackIds.has(track.id)
          || !['main', 'secondary', 'overlay'].includes(track.role) || typeof track.enabled !== 'boolean'
          || !Array.isArray(track.segments)) throw new Error('工程轨道无效。');
      trackIds.add(track.id);
      if (track.role === 'main') { mainCount += 1; if (!track.enabled) throw new Error('主轨不能关闭。'); }
      if (track.role === 'overlay') overlayCount += 1;
      if (track.role === 'secondary') secondaryCount += 1;
      for (const cue of track.segments) {
        if (typeof cue?.id !== 'string' || !cue.id || cueIds.has(cue.id) || typeof cue.text !== 'string'
            || !Number.isInteger(cue.start) || !Number.isInteger(cue.end) || cue.start < 0 || cue.end <= cue.start) throw new Error('工程字幕ID或时间无效。');
        cueIds.add(cue.id);
      }
    }
    if (mainCount !== 1 || overlayCount > 1 || secondaryCount > 1) throw new Error('工程轨道数量无效。');
    return project.tracks;
  }
  function mainTrack(project) { return project.tracks.find(track => track.role === 'main'); }
  // Reconstruct display text only from source-owned word positions and active
  // cleanup ranges. An ambiguous projection remains readable but cannot export.
  function visibleText(cue, gap) {
    const cuts = gap?.provenance?.sources?.ai_cleanup;
    if (cue.disabled || !Array.isArray(cuts)) return cue.text;
    const removed = new Set();
    for (const cut of cuts) {
      const scope = cut.cleanup_scope;
      if (!scope || scope.segment_id !== cue.id) continue;
      const first = scope.item_start, last = scope.item_end, items = cue.items;
      if (!Array.isArray(items) || !Number.isInteger(first) || !Number.isInteger(last)
          || first < 0 || first >= last || last > items.length || cut.start !== items[first].start
          || cut.end !== items[last - 1].end || scope.text !== items.slice(first, last).map(w => w.text).join('')) {
        throw new Error('剪辑与原词项不一致，只能查看，不能导出。');
      }
      for (let i = first; i < last; i++) {
        const word = items[i];
        if (gap.gaps?.some(g => g.removed !== false && g.start <= word.start && word.end <= g.end)) removed.add(i);
      }
    }
    if (!removed.size) return cue.text;
    let cursor = 0, text = '', end = cue.start;
    for (const [i, word] of cue.items.entries()) {
      let token = word.text;
      if (!i && !/^\s/u.test(cue.text)) token = token.trimStart();
      if (i === cue.items.length - 1 && !/\s$/u.test(cue.text)) token = token.trimEnd();
      const at = cue.text.indexOf(token, cursor);
      if (!token || at < 0 || /[\p{L}\p{N}]/u.test(cue.text.slice(cursor, at))
          || !Number.isInteger(word.start) || !Number.isInteger(word.end)
          || word.start < end || word.end <= word.start || word.end > cue.end) {
        throw new Error('剪辑原文或时间无法核实，只能查看，不能导出。');
      }
      text += cue.text.slice(cursor, at) + (removed.has(i) ? '' : token);
      cursor = at + token.length;
      end = word.end;
    }
    if (/[\p{L}\p{N}]/u.test(cue.text.slice(cursor))) throw new Error('原文词项不完整，只能查看，不能导出。');
    return (text + cue.text.slice(cursor)).trim();
  }
  function boundCues(project, track) {
    const links = new Map(), ids = new Set(), targets = new Set();
    for (const link of project.bindings) {
      if (link.target.track_id !== track.id) continue;
      if (!link.id || ids.has(link.id) || link.source.track_id !== mainTrack(project).id
          || links.has(link.source.segment_id) || targets.has(link.target.segment_id)) throw new Error('译文绑定无效。');
      ids.add(link.id);
      links.set(link.source.segment_id, link);
      targets.add(link.target.segment_id);
    }
    return links;
  }
  async function readPacket(review) {
    if (typeof review?.snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(review.sha256)) throw new Error('核对快照或指纹无效。');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(review.snapshot));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== review.sha256) throw new Error('快照指纹不一致，不能导出。请重新生成核对页。');
    const packet = JSON.parse(review.snapshot);
    if (packet.schema !== 'maw.translation-review.v1' || !Array.isArray(packet.entries)
        || !['single', 'backfill', 'bilingual', 'tracks'].includes(packet.mode)
        || typeof packet.translationFirst !== 'boolean') throw new Error('核对协议无效。');
    for (const project of [packet.source, packet.result]) {
      projectTracks(project);
    }
    const sourceSegments = mainTrack(packet.source).segments, resultSegments = mainTrack(packet.result).segments;
    const source = new Map(sourceSegments.map(cue => [cue.id, cue]));
    const target = new Map(resultSegments.map(cue => [cue.id, cue]));
    const track = packet.mode === 'tracks' ? translationTrack(packet.result, packet.translationTrackId) : null;
    const extensions = new Map((track?.segments || []).map(cue => [cue.id, cue]));
    const reviewed = packet.reviewed === true;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (reviewed && (mainTrack(packet.source).id !== mainTrack(packet.result).id
        || !same(packet.source.gap_remove, packet.result.gap_remove)
        || (track && packet.result.bilingual.active_track_id !== track.id))) throw new Error('主轨、剪辑或副轨不一致。');
    const links = reviewed && track ? boundCues(packet.result, track) : null;
    const oldLinks = links && boundCues(packet.source, track);
    const oldTrack = links && packet.source.tracks.find(t => t.id === track.id && t.role === 'secondary');
    const oldCues = new Map((oldTrack?.segments || []).map(cue => [cue.id, cue]));
    if (links && links.size !== extensions.size) throw new Error('译文绑定不完整。');
    const seenTargets = new Set();
    const seen = new Set();
    const expected = sourceSegments.filter(cue => target.has(cue.id)).map(cue => cue.id);
    if (target.size !== expected.length || packet.entries.length !== expected.length) throw new Error('源工程与结果映射不完整。');
    for (const [index, entry] of packet.entries.entries()) {
      const left = source.get(entry.id), right = target.get(entry.id);
      const shown = reviewed && left ? visibleText(left, packet.source.gap_remove) : left?.text;
      const locked = reviewed && (left?.disabled || (!shown && left?.text.trim()));
      if (!left || !right || seen.has(entry.id) || entry.id !== expected[index] || (reviewed && resultSegments[index].id !== entry.id)
          || entry.source !== shown || typeof entry.translation !== 'string' || (locked && entry.translation !== shown)
          || (reviewed && shown.trim() && !entry.translation.trim())
          || entry.start !== left.start || entry.end !== left.end
          || right.start !== left.start || right.end !== left.end
          || entry.editable !== (!left.disabled && Boolean(shown.trim()) && (!track || entry.targetId !== null))) throw new Error('字幕映射、原文或时间不一致。');
      if (track) {
        const extension = extensions.get(entry.targetId);
        const link = links?.get(entry.id);
        if (right.text !== left.text || (reviewed && (!same(left, right)
            || (link?.target.segment_id ?? null) !== entry.targetId))) throw new Error('主副字幕绑定不一致。');
        if (locked) {
          const old = oldCues.get(entry.targetId);
          if (!same(link, oldLinks.get(entry.id)) || (link && (!old || !same(extension, { ...old, disabled: true })))) {
            throw new Error('停用字幕或原有绑定已变化。');
          }
        } else if (entry.targetId === null
          ? entry.translation.trim() !== shown.trim()
          : !extension || seenTargets.has(entry.targetId) || extension.start !== left.start
            || extension.end !== left.end || extension.text !== entry.translation
            || (link && (link.start_offset_ms !== 0 || link.end_offset_ms !== 0))) throw new Error('主副字幕映射不一致。');
        if (entry.targetId !== null) seenTargets.add(entry.targetId);
      } else {
        const clipped = reviewed && packet.mode === 'backfill' && shown !== left.text;
        const preserved = clipped && entry.translation === shown;
        if (clipped && !same(right.items, preserved ? left.items : undefined)) throw new Error('回填词项与核准的可见译文不一致。');
        if ((preserved ? left.text : compose(entry, entry.translation, packet)) !== right.text) throw new Error('字幕映射、原文或时间不一致。');
      }
      seen.add(entry.id);
    }
    if (sourceSegments.some(cue => !target.has(cue.id) && cue.text.trim())) throw new Error('结果漏掉非空字幕。');
    if (track && seenTargets.size !== extensions.size) throw new Error('副字幕映射不完整。');
    return packet;
  }
  function translationTrack(project, id) {
    const tracks = project.tracks.filter(track => track.id === id && track.role === 'secondary');
    if (typeof id !== 'string' || tracks?.length !== 1 || !Array.isArray(tracks[0].segments)) throw new Error('译文副轨无效。');
    const ids = new Set();
    for (const cue of tracks[0].segments) {
      if (typeof cue.id !== 'string' || !cue.id || ids.has(cue.id) || typeof cue.text !== 'string'
          || !Number.isInteger(cue.start) || !Number.isInteger(cue.end) || cue.start < 0 || cue.end <= cue.start) throw new Error('译文副轨ID或时间无效。');
      ids.add(cue.id);
    }
    return tracks[0];
  }
  async function applyEdits(review, edits) {
    const packet = await readPacket(review);
    if (!Array.isArray(edits)) throw new Error('译文修改必须是数组。');
    const entries = new Map(packet.entries.map(entry => [entry.id, entry]));
    const seen = new Set(), result = JSON.parse(JSON.stringify(packet.result));
    const track = packet.mode === 'tracks' ? translationTrack(result, packet.translationTrackId) : null;
    const targets = new Map((track ? track.segments : mainTrack(result).segments).map(cue => [cue.id, cue]));
    const originals = packet.reviewed === true && packet.mode === 'backfill'
      ? new Map(mainTrack(packet.source).segments.map(cue => [cue.id, cue])) : null;
    let changed = 0;
    for (const edit of edits) {
      const entry = entries.get(edit?.id);
      if (!entry?.editable || seen.has(edit.id) || Object.keys(edit).some(key => !['id', 'text'].includes(key))
          || typeof edit.text !== 'string' || !edit.text.trim() || edit.text.length > 20000
          || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(edit.text)) throw new Error(`译文 ${edit?.id || ''} 为空、超长或映射无效。`);
      seen.add(edit.id);
      const text = edit.text.replace(/\r\n?/g, '\n');
      if (text === entry.translation) continue;
      const cue = targets.get(track ? entry.targetId : edit.id);
      const assembled = compose(entry, text, packet);
      const original = originals?.get(edit.id);
      const clipped = original && original.text !== entry.source;
      if (assembled !== cue.text || clipped) {
        // Only the original visible wording can reuse the pre-cut word timings.
        const restore = clipped && text === entry.source;
        cue.text = restore ? original.text : assembled;
        if (restore) cue.items = original.items;
        else delete cue.items;
        for (const [field, schema] of [['inline_bold', 'maw.inline-bold.v1'], ['inline_color', 'maw.inline-color.v1']]) {
          const style = cue[field];
          if (style?.schema === schema && Object.keys(style).length === 3 && /^[0-9a-f]{8}$/.test(style.text_crc32)
              && Array.isArray(style.ranges)) delete cue[field];
        }
        cue._dirty = true;
      }
      changed += 1;
    }
    return { project: result, changed };
  }
  return Object.freeze({ readPacket, applyEdits });
})();
