import { recordLocalAiChange } from './editor-ai-batch.js';
import { MaweSettings } from '../state/editor-settings.js';
// AI 结构任务（M3）：智能合并 / 时间码→字词 / 拆句建议。
// 共同约束：LLM 只产生「内容建议」；一切字幕结构变更（合并、拆分、items 写入）
// 都在前端走既有编辑命令完成，可撤销。任务提交时记录字幕快照（文本+时间范围），
// 回写前逐条核对，任务期间被人工编辑过的条目跳过，绝不静默覆盖人工编辑。
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { MaweProjectMediaInputs } from '../io/editor-project-media-inputs.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';

export let MaweAiStructureTasks;

export function initMaweAiStructureTasks() {



  const SPLIT_MARKER = '\u23AA'; // ⎪ U+23AA，与后端 ai-suggest-split 预设提示词约定一致
  const STRUCT_TASK_LABELS = Object.freeze({
    'ai-smart-merge': () => MAWE_I18N.t('ui.ai.smart.merge.2'),
    'jev-spacing': () => MAWE_I18N.t('ui.ai.jev.task'),
    'ai-suggest-split': () => MAWE_I18N.t('ui.ai.split.suggestion.2'),
    'ai-timecode-items': () => MAWE_I18N.t('ui.timecodes.word.items.2'),
  });



  // 升序去重的合法下标；结构任务统一按此顺序处理。
  function normalizeTargets(targets = []) {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    return [...new Set(targets)]
      .filter((index) => Number.isInteger(index) && index >= 0 && index < segments.length)
      .sort((a, b) => a - b);
  }



  function collectCues(targets, { withTime = false } = {}) {
    const cues = [];
    for (const index of normalizeTargets(targets)) {
      const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
      const text = String(segment?.text ?? '');
      if (!text.trim()) continue;
      let id = String(segment?.id ?? '').trim();
      if (!id) id = `idx-${index}`;
      const cue = { id, segmentId: segment.id || null, segment, index, text };
      if (withTime) {
        const start = Number(segment?.start);
        const end = Number(segment?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
        cue.start = start;
        cue.end = end;
        cue.itemsSnapshot = JSON.stringify(segment.items ?? null);
      }
      cues.push(cue);
    }
    return cues;
  }



  function beginStructureTask(kind, payload, onResult) {
    const context = MaweAiTextTasks.captureTaskContext();
    let presented = false;
    const presentResult = (result) => {
      if (!MaweAiTextTasks.taskContextCurrent(context)) return false;
      onResult(result, context);
      presented = true;
      return true;
    };
    return MaweAiTasks.begin(kind, payload, STRUCT_TASK_LABELS[kind]?.() || 'AI 结构任务', {
      beforeComplete: (_isCurrent, result) => presentResult(result),
    }).then((result) => {
      if (!presented && !presentResult(result)) throw new Error('工程或媒体已切换，已丢弃本次 AI 结果');
    });
  }

  function locateCue(cue) {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const index = cue.segmentId
      ? segments.findIndex((segment) => segment?.id === cue.segmentId)
      : segments.indexOf(cue.segment);
    return index < 0 ? null : { index, segment: segments[index] };
  }

  function splitBindingSnapshot(cue) {
    const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
    const mainTrack = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const bindings = (multi.bindings || []).filter((binding) => binding?.source?.track_id === mainTrack.id
      && binding?.source?.segment_id === cue.segmentId);
    const targets = bindings.map((binding) => {
      const track = (MaweBoot.DATA.tracks || []).find((item) => item.id === binding.target?.track_id);
      const segment = track?.segments?.find((item) => item.id === binding.target?.segment_id);
      const peers = (multi.bindings || []).filter((item) => item?.target?.track_id === binding.target?.track_id
        && item?.target?.segment_id === binding.target?.segment_id).map((item) => item.source);
      return { source: binding.source, target: binding.target, peers,
        segment: segment && { id: segment.id, text: segment.text, start: segment.start, end: segment.end, items: segment.items } };
    });
    return JSON.stringify(targets);
  }

  function splitBindingState(cue) {
    const current = locateCue(cue);
    if (!current) return 'changed';
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const bindings = MaweMultiSubtitleCore.getMultiSubtitleState().bindings || [];
    const matches = bindings.filter((binding) => binding?.source?.track_id === main.id
      && binding?.source?.segment_id === cue.segmentId);
    if (!matches.length) return 'unbound';
    const target = matches[0].target;
    const shared = bindings.filter((binding) => binding?.target?.track_id === target?.track_id
      && binding?.target?.segment_id === target?.segment_id).length > 1;
    const active = MaweMultiSubtitleCore.multiSubtitleVisible?.()
      && MaweMultiSubtitleCore.bindingForMainIndex?.(current.index);
    return matches.length === 1 && !shared && active?.id === matches[0].id && MaweDom.multiSubtitleSplitModal
      ? 'linked' : 'unsupported';
  }

  function presentStructure(kind, cues, result, context) {
    const byId = new Map(cues.map((cue) => [cue.id, cue]));
    const isTiming = kind === 'ai-timecode-items';
    const isSplit = kind === 'ai-suggest-split';
    const values = isTiming ? result?.items || {} : result?.texts || {};
    const describeItems = (items) => Array.isArray(items)
      ? items.map((item) => `${item.text} (${item.start}–${item.end} ms)`).join('  ') : '';
    const rows = cues.map((cue) => ({
      id: cue.id, index: cue.index, start: cue.start, end: cue.end,
      source: cue.text, before: isTiming ? describeItems(JSON.parse(cue.itemsSnapshot)) : cue.text,
      after: isTiming ? describeItems(values[cue.id]) : String(values[cue.id] || ''), checked: true,
    }));
    const refresh = (currentRows) => currentRows.map((row) => {
      const cue = byId.get(row.id);
      const segment = MaweAiTextTasks.taskContextCurrent(context) ? locateCue(cue)?.segment : null;
      let reason = '';
      if (!MaweAiTextTasks.taskContextCurrent(context)) reason = '工程或媒体已切换';
      else if (!segment || segment.text !== cue.text) reason = '原字幕已修改或删除';
      else if (cue.itemsSnapshot !== undefined && (Number(segment.start) !== cue.start || Number(segment.end) !== cue.end
        || JSON.stringify(segment.items ?? null) !== cue.itemsSnapshot)) reason = '字幕时间或字词已修改';
      else if (isSplit && splitBindingSnapshot(cue) !== cue.bindingSnapshot) reason = '副字幕或绑定已修改';
      else if (isSplit && splitBindingState(cue) === 'unsupported') reason = '此绑定暂不能联动拆分';
      else if (!row.after.trim()) reason = '模型未返回有效结果';
      else if (isSplit && parseSplitMarker(cue.text, row.after) == null) {
        if (row.after !== row.before || !row.local) reason = '拆分断点不可用';
        else if (row.local.draft === row.local.initial) reason = '没有变化';
      }
      else if (!isTiming && !isSplit && row.before === row.after) reason = '没有变化';
      const conflict = Boolean(reason);
      if (!conflict && isSplit && splitBindingState(cue) === 'linked') reason = '需逐条联动拆分';
      const offset = isSplit && !conflict ? parseSplitMarker(cue.text, row.after) : null;
      const structure = offset ? [cue.text.slice(0, offset).trimEnd(), cue.text.slice(offset).trimStart()].join('\n') : '';
      return { ...row, reason, conflict, structure };
    });
    const apply = async (selectedRows) => {
      if (!await MaweAiTextTasks.waitForTaskApply(context)) return [];
      const valid = refresh(selectedRows).filter((row) => !row.conflict);
      const chosen = valid.map((row) => byId.get(row.id));
      if (!chosen.length) return [];
      if (isTiming) return applyTimecodeItems(chosen, { ...result, items: Object.fromEntries(chosen.map((cue) => [cue.id, values[cue.id]])) });
      if (isSplit) {
        const unbound = chosen.filter((cue) => splitBindingState(cue) === 'unbound');
        const selected = unbound.length ? unbound : chosen.slice(0, 1);
        return applySplitSuggestions(selected, Object.fromEntries(valid.map((row) => [row.id, row.after])), (id, index) => {
          const row = valid.find((item) => item.id === id);
          const cue = byId.get(id);
          return Boolean(row && cue && locateCue(cue)?.index === index && !refresh([row])[0].conflict);
        });
      }
      return [];
    };
    const label = STRUCT_TASK_LABELS[kind]?.();
    if (!MaweAiPreview?.present({ label, rows, refresh, apply,
      local: isSplit ? { kind: 'split', context, cues, offset: parseSplitMarker } : null })) throw new Error('无法保存 AI 建议，请先处理已有结果');
  }



  // === 智能合并：复用编辑器合并计划，确认时才写入结构和润色文本 ===

  function spacingPayload(jev, parts) {
    return {
      left: Array.from(parts[0]).slice(-48).join(''), right: Array.from(parts[1]).slice(0, 48).join(''),
      expectedModel: jev.model,
      expectedProvider: jev.provider || 'typesafe',
      ...(jev.baseUrl ? { expectedBaseUrl: jev.baseUrl, expectedReasoningMode: jev.reasoningMode } : {}),
      ...(jev.provider === 'bailian' ? { expectedHost: jev.bailianHost } : {}),
    };
  }

  let spacingQueue = Promise.resolve();

  // Only intercept a user command for a single junction. A declined command
  // continues through the synchronous editor path, including its normal guards.
  function tryAutoMerge(targets, onMerged, sourceIndex) {
    const jev = MaweAiSettings.serverSettings?.jev;
    if (!jev?.autoSpacing || !(jev.ready ?? jev.hasApiKey) || !MaweAiSettings.aiEnabled() || !MaweAiSettings.serverAvailable()) return false;
    const indexes = normalizeTargets(targets);
    if (indexes.length !== 2 || indexes[1] !== indexes[0] + 1) return false;
    const rule = MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule;
    let local;
    MaweSegmentOps.mergeSegments(indexes, onMerged, sourceIndex, {
      onLocalMerge(record, result, sources) {
        const { merged } = result;
        local = { ...result, record, sources, original: JSON.stringify([merged.text, merged.items, merged.start, merged.end]) };
      },
    });
    if (!local) return true;
    const sources = local.sources;
    const parts = sources.map(segment => String(segment.text || ''));
    if (parts.some(part => !part.trim())) return true;
    const context = MaweAiTextTasks.captureTaskContext();
    const payload = { ...spacingPayload(jev, parts), automatic: true };

    // AI jobs share one progress slot. Queue only the decisions, never the edits.
    const current = () => {
      const config = MaweAiSettings.serverSettings?.jev;
      return MaweAiTextTasks.taskContextCurrent(context) && MaweAiSettings.aiEnabled() && config?.autoSpacing
        && config.model === jev.model && config.provider === jev.provider
        && config.baseUrl === jev.baseUrl && config.reasoningMode === jev.reasoningMode
        && (jev.provider !== 'bailian' || config.bailianHost === jev.bailianHost)
        && AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.includes(local.merged);
    };
    spacingQueue = spacingQueue.then(async () => {
      if (!current() || MaweAiTasks.active || MaweAiPreview?.hasPending()) return;
      await MaweAiTasks.begin('jev-spacing', payload, STRUCT_TASK_LABELS['jev-spacing']?.(), {
        beforeComplete: async (isCurrent, result, onWait) => {
          if (!current() || !await MaweAiTextTasks.waitForTaskApply(context, isCurrent, onWait) || !current()) return true;
          if (result.useLocal || !['', ' '].includes(result.separator)) {
            MaweHint.flashHint(MAWE_I18N.t('ui.ai.jev.fallback'), 'warning');
            return true;
          }
          const join = AsrEditorUtils.joinSegmentTextsMassFold(sources, result.separator, rule);
          const direct = result.separator === ' ' ? AsrEditorUtils.joinSegmentTextsMassFold(sources, '', rule) : null;
          const owner = MaweSegmentOps.applyMergeSpacing(local, join, direct);
          if (owner) recordLocalAiChange(owner, 'AI 智能合并', AsrEditorUtils.getMainTrack(MaweBoot.DATA).id,
            [{ segment: local.merged, before: parts.join('│') }]);
          return true;
        },
      });
    }).catch(() => {
      if (current()) MaweHint.flashHint(MAWE_I18N.t('ui.ai.jev.fallback'), 'warning');
    });
    return true;
  }

  function runSmartMerge(targets = [], spacingOnly = false) {
    if (!MaweAiSettings.serverAvailable()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.features.are.only.available.in.the.local.server'), 'invalid');
      return;
    }
    if (MaweAiTasks.active || MaweAiPreview?.hasPending()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.an.ai.task.is.already.running.wait.for.it'), 'invalid');
      return;
    }
    const indexes = normalizeTargets(targets);
    if (indexes.length < 2) {
      MaweHint.flashHint(MAWE_I18N.t('ui.select.at.least.two.subtitles.to.merge'), 'invalid');
      return;
    }
    const plan = MaweSegmentOps.previewMerge(indexes, true);
    if (!plan) return;
    const cues = collectCues(indexes, { withTime: true });
    if (cues.length !== indexes.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.selected.subtitles.have.no.text.to.merge'), 'invalid');
      return;
    }
    const parts = cues.map(cue => cue.text);
    const { id, text, start, end } = plan.merged;
    const kind = spacingOnly ? 'jev-spacing' : 'ai-smart-merge';
    const jev = MaweAiSettings.serverSettings?.jev;
    const bailian = jev?.provider === 'bailian';
    if (spacingOnly) {
      if (parts.length !== 2 || !(jev?.ready ?? jev?.hasApiKey) || (bailian && !jev.bailianHost)) {
        const problem = !bailian ? MAWE_I18N.t('ui.ai.jev.check_llm') : !jev.hasApiKey
          ? MAWE_I18N.t('ui.ai.jev.missing') : MAWE_I18N.t('ui.ai.jev.invalid');
        MaweHint.flashHint(problem, 'invalid');
        return;
      }
    }
    beginStructureTask(kind, spacingOnly ? spacingPayload(jev, parts) : {
      mergedId: id, mergedText: text, parts,
      lang: MaweAiTextTasks.detectTaskLang([{ text }]),
    }, (result, context) => {
      const separator = spacingOnly ? result?.separator : undefined;
      if (spacingOnly && (!['', ' '].includes(separator) || MaweSegmentOps.previewMerge(indexes)?.snapshot !== plan.snapshot)) {
        throw new Error(MAWE_I18N.t('ui.ai.jev.failed'));
      }
      const after = spacingOnly ? MaweSegmentOps.previewMerge(indexes, false, separator).merged.text : String(result?.texts?.[id] || '');
      const secondary = plan.mergedExtension;
      const decision = spacingOnly ? (separator ? MAWE_I18N.t('ui.ai.jev.space') : MAWE_I18N.t('ui.ai.jev.join')) : '';
      const rows = [{
        id, index: indexes[0], start, end, before: parts.join('\n'), after,
        structure: secondary ? MAWE_I18N.t('ui.secondary.subtitle') + ' ' + plan.secondaryCount + ' → 1\n' + secondary.text
          + (plan.sync ? '\n' + MAWE_I18N.t('ui.ai.lab.structure.sync') : '') : '',
        structuralChange: true, checked: true,
      }];
      const refresh = drafts => drafts.map(row => {
        let reason = '';
        if (!MaweAiTextTasks.taskContextCurrent(context)) reason = '工程或媒体已切换';
        else if (!after.trim()) reason = '模型未返回有效结果';
        else if (MaweSegmentOps.previewMerge(indexes)?.snapshot !== plan.snapshot) reason = '字幕、说话人或绑定已修改';
        return { ...row, reason, conflict: Boolean(reason) };
      });
      const apply = async selected => {
        if (!await MaweAiTextTasks.waitForTaskApply(context)) return [];
        if (!refresh(selected).some(row => !row.conflict)) return [];
        if (!MaweSegmentOps.mergeSegments(indexes, null, null, { text: after, snapshot: plan.snapshot, separator })) return [];
        const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
        const owner = MaweHistory.editorHistory?.peekUndo();
        if (owner) recordLocalAiChange(owner, 'AI 智能合并', track.id,
          [{ segment: track.segments[indexes[0]], before: parts.join('│') }]);
        return [id];
      };
      const label = spacingOnly ? MaweAiSettings.decisionLabel(jev) + ' · ' + decision : MAWE_I18N.t('ui.ai.lab.merge.title', parts.length);
      if (!MaweAiPreview.present({ label, rows, refresh, apply,
        local: !spacingOnly && !secondary ? { kind: 'merge', context, cues, merged: plan.merged } : null })) {
        throw new Error('无法保存 AI 建议，请先处理已有结果');
      }
    }).catch(error => MaweHint.flashHint(error.message || 'AI 任务失败', 'invalid'));
  }

  // === 拆分建议：LLM 只给「⎪」断点，结构操作走 split 核心 API ===

  function runSuggestSplit(targets = []) {
    if (!MaweAiSettings.serverAvailable()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.features.are.only.available.in.the.local.server'), 'invalid');
      return;
    }
    const cues = collectCues(targets, { withTime: true });
    if (!cues.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.selected.cues.have.no.text.to.process'), 'invalid');
      return;
    }
    const lang = MaweAiTextTasks.detectTaskLang(cues);
    cues.forEach((cue) => { cue.bindingSnapshot = splitBindingSnapshot(cue); });
    beginStructureTask('ai-suggest-split', {
      cues: cues.map(({ id, text }) => ({ id, text })),
      lang,
    }, (result, context) => presentStructure('ai-suggest-split', cues, result, context))
      .catch((error) => MaweHint.flashHint(error.message || 'AI 任务失败', 'invalid'));
  }



  // 标记文本必须与原文逐字符一致（去掉恰好一个 ⎪ 后），否则视为不可靠。
  function parseSplitMarker(originalText, markedText) {
    const text = String(markedText ?? '');
    const first = text.indexOf(SPLIT_MARKER);
    if (first < 0 || text.indexOf(SPLIT_MARKER, first + 1) >= 0) return null;
    if (first <= 0 || first >= originalText.length) return null;
    if (text.slice(0, first) + text.slice(first + SPLIT_MARKER.length) !== originalText) return null;
    // 单词型拆分核心把连续空白后的偏移作为断点；模型也常把标记放在空白前。
    let offset = first;
    while (offset < originalText.length && /\s/u.test(originalText[offset])) offset += 1;
    return offset < originalText.length ? offset : null;
  }



  /** @param {(id: string, index: number) => boolean} [validateBeforeCommit] */
  function applySplitSuggestions(cues, texts, validateBeforeCommit = () => true) {
    const rows = [];
    const notes = [];
    let stale = 0;
    let missing = 0;
    let invalid = 0;
    for (const cue of cues) {
      const marked = typeof texts[cue.id] === 'string' ? texts[cue.id] : '';
      if (!marked) { missing += 1; continue; }
      const current = locateCue(cue);
      const segment = current?.segment;
      if (!segment || segment.text !== cue.text) { stale += 1; continue; }
      const offset = parseSplitMarker(cue.text, marked);
      if (offset == null) { invalid += 1; continue; }
      rows.push({ id: cue.id, index: current.index, segment, offset });
    }
    const mainTrack = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const bindings = MaweMultiSubtitleCore.getMultiSubtitleState().bindings || [];
    const bindingsFor = (row) => bindings.filter((binding) => binding?.source?.track_id === mainTrack.id
      && binding?.source?.segment_id === row.segment.id);
    if (rows.length === 1) {
      const row = rows[0];
      const matches = bindingsFor(row);
      const target = matches[0]?.target;
      const sharedTarget = target && bindings.filter((binding) => binding?.target?.track_id === target.track_id
        && binding?.target?.segment_id === target.segment_id).length > 1;
      const activeBinding = MaweMultiSubtitleCore.multiSubtitleVisible?.()
        && MaweMultiSubtitleCore.bindingForMainIndex?.(row.index);
      if (matches.length === 1 && !sharedTarget && activeBinding?.id === matches[0].id
        && MaweDom.multiSubtitleSplitModal) {
        if (MaweSplitCore.pendingLinkedSplit || MaweDom.multiSubtitleSplitModal.classList.contains('show')) {
          MaweHint.flashHint(MAWE_I18N.t('ui.close.the.current.split.dialog.before.retrying.the.ai'), 'warning');
          return [];
        }
        const state = MaweSplitCore.linkedSplitState(row.index, { mainOffset: row.offset });
        if (state) {
          MaweSplitCore.pendingLinkedSplit = state;
          const previewToken = MaweAiPreview?.token?.();
          state.onAiSplitCommitted = () => {
            const owner = MaweHistory.editorHistory?.peekUndo();
            if (owner) recordLocalAiChange(owner, 'AI 拆分字幕', mainTrack.id, [{
              segment: mainTrack.segments[state.mainIndex], before: row.segment.text,
              after: mainTrack.segments.slice(state.mainIndex, state.mainIndex + 2).map(cue => cue.text).join('│'),
            }]);
            MaweAiPreview?.consume([row.id], previewToken);
          };
          state.onAiBeforeCommit = () => previewToken === MaweAiPreview?.token?.()
            && validateBeforeCommit(row.id, state.mainIndex);
          MaweAiPreview?.close();
          MaweDom.multiSubtitleSplitModal.classList.add('show');
          MaweSplitCore.renderLinkedSplitText(state);
          return [];
        }
      }
    }
    // 预构建拆分对（纯读操作）：时长不足等非法切点在命令外剔除。
    const pairs = [];
    let bound = 0;
    for (const row of rows) {
      if (bindingsFor(row).length) { bound += 1; continue; }
      const splitMs = MaweSplitCore.splitTimeForTextOffset(row.segment, row.offset);
      const pair = MaweSplitCore.buildSplitPair(
        row.segment,
        row.offset,
        splitMs,
        row.segment.id || `main-${row.index}`,
        true,
        null,
        {},
      );
      if (pair) pairs.push({ id: row.id, index: row.index, segment: row.segment, pair });
      else invalid += 1;
    }
    if (!pairs.length) {
      if (stale) notes.push(`${stale} 条在任务期间被修改，已跳过`);
      if (missing) notes.push(`${missing} 条模型未返回`);
      if (invalid) notes.push(`${invalid} 条断点不可用`);
      if (bound) notes.push(`${bound} 条已绑定副字幕，请逐条联动拆分`);
      MaweHint.flashHint(`AI 拆分建议${skipHintSuffix(notes)}`, 'invalid');
      return [];
    }
    MaweCommands.run('AI 拆分字幕', (command) => {
      MaweSelection.clearSelection({ commitCuePanel: false });
      const touched = [];
      // 从后往前拆：先处理大下标，避免插入段导致前面的下标位移。
      for (const row of [...pairs].sort((a, b) => b.index - a.index)) {
        MaweSplitCore.replaceSegmentWithSplit(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, row.index, row.pair);
        touched.push(row.pair.left, row.pair.right);
      }
      MaweMultiSubtitleCore.markMainSegmentsDirty(touched);
      command.commit({ cueList: true });
      if (command.record) recordLocalAiChange(command.record, 'AI 拆分字幕', mainTrack.id, pairs.map(({ segment, pair }) => ({
        segment: pair.left, before: segment.text, after: pair.left.text + '│' + pair.right.text,
      })));
      MaweSelection.selectOnly(pairs[0].index);
      MaweSelection.lastClickedIdx = pairs[0].index;
      MaweViewUpdates.invalidate({ preview: 'update' });
      if (stale) notes.push(`${stale} 条期间被修改已跳过`);
      if (missing) notes.push(`${missing} 条模型未返回`);
      if (invalid) notes.push(`${invalid} 条断点不可用`);
      if (bound) notes.push(`${bound} 条已绑定副字幕，请逐条联动拆分`);
      MaweHint.flashHint(
        `已按 AI 建议拆分 ${pairs.length} 条字幕${notes.length ? `（${notes.join('；')}）` : ''}`,
        'success',
      );
    });
    return pairs.map(({ id }) => id);
  }



  // === 时间码→字词：本地对齐模型经后端 runner 生成 items，按 id 回写 ===

  function missingTimingTargets(targets = []) {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    return normalizeTargets(targets).filter(index => {
      const segment = segments[index];
      return segment.text?.trim() && !segment.items?.some(item =>
        item?.text && Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start);
    });
  }

  function runTimecodeItems(targets = [], missingOnly = false) {
    if (!MaweAiSettings.serverAvailable()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.features.are.only.available.in.the.local.server'), 'invalid');
      return;
    }
    const config = MaweBoot.SERVER_CONFIG || {};
    if (!config.sourceMediaId || MaweProjectMediaInputs?.currentMediaBlobUrl) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.editor.has.no.bound.media.timecode.alignment.is'), 'invalid');
      return;
    }
    const cues = collectCues(missingOnly ? missingTimingTargets(targets) : targets, { withTime: true });
    if (!cues.length) {
      MaweHint.flashHint(missingOnly ? MAWE_I18N.t('ui.ai.lab.timing.complete') : MAWE_I18N.t('ui.selected.cues.lack.valid.text.and.time.ranges'), 'invalid');
      return;
    }
    beginStructureTask('ai-timecode-items', {
      missingOnly,
      cues: cues.map(({ id, text, start, end }) => ({ id, text, start, end })),
      lang: AsrEditorUtils.getMainTrack(MaweBoot.DATA).language || '',
      bindingGeneration: typeof config.bindingGeneration === 'number' ? config.bindingGeneration : null,
      sourceMediaId: config.sourceMediaId ?? null,
    }, (result, context) => presentStructure('ai-timecode-items', cues, result, context))
      .catch((error) => MaweHint.flashHint(error.message || 'AI 任务失败', 'invalid'));
  }



  function applyTimecodeItems(cues, result) {
    const itemsById = result?.items && typeof result.items === 'object' ? result.items : {};
    const rows = [];
    const notes = [];
    let stale = 0;
    let missing = 0;
    for (const cue of cues) {
      const items = Array.isArray(itemsById[cue.id]) ? itemsById[cue.id] : null;
      if (!items || !items.length) { missing += 1; continue; }
      const segment = locateCue(cue)?.segment;
      // 文本或时间在任务期间变过的条目跳过：items 按提交时的范围生成。
      if (!segment || segment.text !== cue.text
        || Number(segment.start) !== cue.start || Number(segment.end) !== cue.end
        || JSON.stringify(segment.items ?? null) !== cue.itemsSnapshot) {
        stale += 1;
        continue;
      }
      rows.push({ id: cue.id, segment, items });
    }
    if (!rows.length) {
      if (stale) notes.push(`${stale} 条在任务期间被修改，已跳过`);
      if (missing) notes.push(`${missing} 条对齐失败`);
      MaweHint.flashHint(`时间码→字词${skipHintSuffix(notes)}`, 'invalid');
      return [];
    }
    const timedCount = rows.filter(({ segment }) => segment.items?.length).length;
    if (timedCount) {
      const message = MAWE_I18N.t('ui.replace.existing.word.timestamps.on.count.subtitles');
      if (!window.confirm(message.replace('{count}', String(timedCount)))) {
        MaweHint.flashHint(MAWE_I18N.t('ui.ai.word.timing.was.not.applied'), 'warning');
        return [];
      }
    }
    MaweCommands.run('时间码→字词', (command) => {
      rows.forEach(({ segment, items }) => {
        segment.items = items.map((item) => ({
          text: String(item.text),
          start: Number(item.start),
          end: Number(item.end),
        }));
        segment._dirty = true;
      });
      command.commit({ cueList: true, waveform: 'overlay' });
      if (command.record) recordLocalAiChange(command.record, '补字词时间码', AsrEditorUtils.getMainTrack(MaweBoot.DATA).id,
        rows.map(({ segment }) => ({ segment, before: segment.text, action: 'timing' })));
      MaweHistory.updateUndoRedoButtons();
      if (stale) notes.push(`${stale} 条期间被修改已跳过`);
      if (missing) notes.push(`${missing} 条对齐失败`);
      MaweHint.flashHint(
        `已为 ${rows.length} 条字幕写入字词时间码${notes.length ? `（${notes.join('；')}）` : ''}`,
        'success',
      );
    });
    const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
    if (warnings.length) {
      console.warn('[ai] 时间码对齐告警：', warnings.join('；'));
    }
    return rows.map(({ id }) => id);
  }



  function skipHintSuffix(notes) {
    return notes.length ? `：${notes.join('；')}` : '：没有需要处理的字幕';
  }



  MaweAiStructureTasks = Object.freeze({
    tryAutoMerge,
    runSmartMerge,
    runSuggestSplit,
    runTimecodeItems,
    missingTimingTargets,
    collectCues,
  });
}
