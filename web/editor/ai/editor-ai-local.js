import { MaweBoot } from '../boot/editor-boot.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { commitLocalRows, localBoundary, localEligible, referencedIds } from './editor-ai-local-apply.js';
import { reviewCategory, reviewPlan, editPart } from './editor-ai-local-plan.js';

function prepare(row, options, refs) {
  const { kind, groups, merged } = options;
  if (kind === 'spoken') return row.local;
  if (kind === 'combo') {
    const group = groups[row.id], before = group.before.map(c => c.segment);
    if (group.blocked) return { ...reviewPlan('校对', before, group.after), marker: true };
    if (!localEligible(before, refs)) return null;
    return reviewPlan(reviewCategory(before, group.after), before, group.after);
  }
  const originals = kind === 'merge' ? options.cues.map(c => c.segment) : [options.byId.get(row.id)?.segment];
  const first = originals[0];
  if (!first || !localEligible(originals, refs) || !row.after.trim()) return null;
  if (kind === 'split') {
    const offset = options.offset(first.text, row.after);
    if (!offset) return row.after === row.before ? reviewPlan('断句', originals, [first]) : null;
    const time = MaweSplitCore.splitTimeForTextOffset(first, offset);
    const pair = MaweSplitCore.buildSplitPair(first, offset, time, first.id, true, null, {});
    return pair && reviewPlan('断句', originals, [pair.left, pair.right]);
  }
  const part = editPart(merged || first, row.after);
  if (!part) return null;
  return reviewPlan(merged ? '断句' : kind === 'ai-bold' ? '关键词加粗' : '校对', originals, [part]);
}

export function prepareLocalReview(pending, options) {
  const refs = referencedIds(MaweBoot.DATA);
  const byId = new Map(options.cues?.map(c => [c.id, c]));
  let boundary = localBoundary();
  for (const row of pending.rows) {
    const work = prepare(row, { ...options, byId }, refs);
    if (work) row.local = work;
  }
  if (!pending.rows.some(row => row.local)) return;
  const textOnly = options.kind.startsWith('ai-');
  pending.view.local = !textOnly && pending.rows.every(row => row.local);
  pending.local = {
    textOnly,
    async apply(rows, live) {
      if (!await MaweAiTextTasks.waitForTaskApply(options.context, live)) return [];
      const guard = () => live() && MaweAiTextTasks.taskContextCurrent(options.context)
        && pending.refresh(rows.map(row => ({ ...row }))).every(r => !r.conflict);
      const ids = commitLocalRows(rows, pending.label, boundary, guard, options.applyMarker);
      if (ids.length) boundary = localBoundary();
      options.done?.(ids);
      return ids;
    },
    needsCommit(rows) {
      return options.kind === 'spoken' || rows.some(row => {
        const work = row.local;
        return work && work.draft !== work.initial && (!textOnly || work.draft.parts.length !== 1 || work.draft.gap?.enabled);
      });
    },
  };
}
