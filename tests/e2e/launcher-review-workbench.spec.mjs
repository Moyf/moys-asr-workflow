import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test.beforeEach(async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const call = runtime.callBackend;
    window.reviews = [];
    runtime.callBackend = async (method, payload) => {
      if (method === 'submit_ai_review') window.reviews.push(payload);
      if (method === 'run_llm_postprocess') window.requested = [payload.manualReview, payload.generateComparison];
      return call(method, payload);
    };
  });
});

async function start(page, tab = 'toolboxComboTab', outputMode) {
  await page.locator('#navAI').click();
  await page.locator('#' + tab).click();
  await page.locator('#toolboxInputPath').fill('source.srt');
  if (outputMode) await page.locator('#postprocessOutputMode').selectOption(outputMode);
  await expect(page.locator('#postprocessManualReview')).not.toBeChecked();
  await page.locator('#postprocessManualReview').check();
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#aiReview')).toBeVisible();
}

test('autosaved edits reopen without applying, and opting out clears the checkpoint', async ({ page }, info) => {
  await start(page);
  await page.locator('#reviewAutosave').check();
  await page.locator('#reviewEdit').click();
  await page.locator('.review-input').last().fill('保留这次手改');
  await expect(page.locator('#reviewDraftStatus')).toContainText('已保存');
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#reviewDraftStatus')).toContainText('已恢复');
  await expect(page.locator('.review-input').last()).toHaveValue('保留这次手改');
  await expect(page.locator('#reviewAutosave')).toBeChecked();
  await expect(page.locator('#reviewTools')).toHaveCSS('gap', '8px');
  await page.screenshot({ path: info.outputPath('restored.png') });
  await page.locator('#reviewAutosave').uncheck();
  await expect(page.locator('#reviewDraftStatus')).toBeEmpty();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#aiReview')).toBeVisible();
  await expect(page.locator('#reviewAutosave')).not.toBeChecked();
  await expect(page.locator('.review-input')).toHaveCount(0);
});

test('review is independent of comparison, survives Escape and submits unfiltered decisions once', async ({ page }) => {
  await start(page);
  expect(await page.evaluate(() => window.requested)).toEqual([true, false]);
  await expect(page.locator('#reviewManuscript [data-group="g1"] .review-line')).toHaveCount(2);
  await expect(page.locator('#reviewManuscript mark').first()).toBeVisible();
  await page.locator('#reviewReset').click();
  await page.locator('#reviewBulk').click();
  await page.locator('#reviewUndo').click();
  await page.locator('#reviewRedo').click();
  await page.locator('#reviewEdit').click();
  await page.locator('#reviewDetail .review-input').last().fill('再开始吧');
  await page.locator('#reviewSpeaker').selectOption('B');
  await expect(page.locator('#reviewManuscript [data-group]')).toHaveCount(1);
  await expect(page.locator('#reviewKeep')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#reviewKeep').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#reviewReturn')).toBeVisible();
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await page.locator('#reviewReturn').click();
  await page.mouse.click(4, 4);
  await expect(page.locator('#reviewReturn')).toBeFocused();
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await page.locator('#reviewReturn').click();
  await page.locator('#reviewApply').evaluate(el => { el.click(); el.click(); });
  await expect(page.locator('#aiReview')).not.toBeVisible();
  const answers = await page.evaluate(() => window.reviews);
  expect(answers).toHaveLength(1);
  expect(answers[0].answer.decisions).toEqual([
    { id: 'g1', choice: 'edit', rows: [
      { text: '录音已经准备好了', bold: [[2, 4]], colors: [] },
      { text: '再开始吧', bold: [], colors: [] },
    ] },
    { id: 'g2', choice: 'keep' }, { id: 'g3', choice: 'keep' },
  ]);
});

test('translation blocks hidden blank edits and only permits a complete result', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  await start(page, 'toolboxLlmTab');
  await expect(page.locator('#reviewKeep')).toBeHidden();
  await expect(page.locator('#reviewMarkers')).toBeHidden();
  await page.locator('#reviewEdit').click();
  await page.locator('#reviewDetail .review-input').first().fill(' ');
  await page.locator('#reviewSpeaker').selectOption('B');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewError')).not.toBeEmpty();
  await expect(page.locator('#reviewDetail .review-input').first()).toBeFocused();
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await page.locator('#reviewDetail .review-input').first().fill('Ready.');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer.decisions.map(d => d.choice))).toEqual(['edit', 'accept', 'accept']);
});

test('marker-only and cancel never send text', async ({ page }) => {
  await start(page);
  await page.locator('#reviewMarkers').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  const answers = await page.evaluate(() => window.reviews);
  expect(answers.map(entry => entry.answer)).toEqual([{ action: 'markers' }, { action: 'cancel' }]);
  expect(answers[0].reviewId).not.toBe(answers[1].reviewId);
});

test('an expired confirmation never applies to a newer review', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const call = runtime.callBackend;
    let token = 'first';
    runtime.callBackend = async (method, payload) => {
      if (method === 'get_ai_review') {
        return token ? { ok: true, pending: true, reviewId: token, view: { operation: 'resegment', groups: [
          { id: 'g1', changed: true, start: 0, end: 1000, source: [{ text: 'source' }], suggested: [{ text: token }],
            alternatives: [{ id: 's1', type: 'split', reason: 'pause', rows: [
              { text: token, start: 0, end: 400 }, { text: 'end', start: 500, end: 1000 },
            ] }] },
        ] } } : { ok: true, pending: false };
      }
      if (method === 'submit_ai_review') {
        window.reviews.push(payload);
        if (token === 'first') {
          token = 'second';
          return { ok: false, code: 'stale_review' };
        }
        token = '';
        return { ok: true };
      }
      return call(method, payload);
    };
    runtime.onBackendEvent({ type: 'ai_review_ready' });
  });
  await expect(page.locator('#reviewManuscript')).toContainText('first');
  await page.locator('#reviewKeep').click();
  await page.locator('#reviewAlternatives summary').click();
  await page.locator('[data-alternative="s1"]').click();
  await page.locator('#reviewEdit').click();
  await page.locator('.review-input').first().fill('previous draft');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewManuscript')).toContainText('second');
  await expect(page.locator('#reviewUndo')).toBeDisabled();
  await expect(page.locator('.review-input')).toHaveCount(0);
  await expect(page.locator('[data-alternative="s1"]')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.reviews[0].answer.decisions[0].alternativeId)).toBe('s1');
  await expect(page.locator('#reviewAccept')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.reviews.map(r => r.reviewId))).toEqual(['first']);
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
});

test('host break alternatives affect the manuscript and only send an ID', async ({ page }) => {
  await start(page);
  const first = page.locator('.review-passage[data-group="g1"]');
  await page.locator('#reviewAlternatives summary').click();
  await page.locator('[data-alternative="j1"]').click();
  await expect(first.locator('.review-line')).toHaveCount(1);
  await page.locator('#reviewUndo').click();
  await expect(first.locator('.review-line')).toHaveCount(2);
  await page.locator('#reviewRedo').click();
  await page.locator('#reviewBulk').click();
  await expect(first).toHaveAttribute('data-state', 'adjusted');
  await page.locator('#reviewSearch').fill('50');
  await expect(first).toHaveCount(0);
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer.decisions[0]))
    .toEqual({ id: 'g1', choice: 'alternative', alternativeId: 'j1' });
});

test('a missing next snapshot and failed confirmation never discard or replay the open draft', async ({ page }) => {
  await start(page);
  await page.locator('#reviewEdit').click();
  const input = page.locator('.review-input').first();
  await input.fill('手改仍在');
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    window.recoverReads = [];
    window.rejectSubmit = true;
    runtime.callBackend = async (method, payload) => {
      if (method === 'get_ai_review' && window.recoverReads.length < 2) {
        window.recoverReads.push(payload);
        return { ok: true, pending: true, reviewId: 'missing', unchanged: true };
      }
      if (method === 'submit_ai_review' && window.rejectSubmit) {
        window.rejectSubmit = false;
        return { ok: false, code: 'invalid_review_answer', detail: 'private rejection detail' };
      }
      return call(method, payload);
    };
    runtime.onBackendEvent({ type: 'ai_review_ready' });
  });
  await expect.poll(() => page.evaluate(() => window.recoverReads)).toEqual([{ knownReviewId: expect.any(String) }, {}]);
  await expect(page.locator('#reviewError')).not.toBeEmpty();
  await expect(input).toHaveValue('手改仍在');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeVisible();
  await expect(page.locator('#reviewError')).not.toBeEmpty();
  await expect(page.locator('#reviewError')).toContainText('请检查改写内容和样式');
  await expect(page.locator('#reviewError')).not.toContainText('private rejection detail');
  await expect(input).toHaveValue('手改仍在');
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews.map(r => r.answer))).toEqual([{ action: 'cancel' }]);
});

test('inspect all quantities or pauses independently, retaining hidden drafts on heartbeats and narrow SRT review', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    window.heartbeat = [];
    runtime.callBackend = async (method, payload) => {
      const result = await call(method, payload);
      if (method !== 'get_ai_review' || !result.pending) return result;
      if (result.unchanged) {
        window.heartbeat.push({ payload, keys: Object.keys(result).sort() });
        return result;
      }
      window.reviewToken = result.reviewId;
      result.view.groups = ['开场', '15 秒', '3.5 kg', '2 千瓦时', '三百元', '一下', '第一段', '先说后说'].map((text, i) => {
        const start = i * 2000, end = start + 1600;
        const cue = text => ({ text, start, end });
        return {
          id: 'g' + i, start, end, speaker: 'A', changed: i === 1, locked: false, kinds: [],
          source: [cue(text)], suggested: [cue(i === 1 ? '50 秒' : text)],
          alternatives: i !== 7 ? [] : [{ id: 's1', type: 'split', reason: 'pause', rows: [
            { ...cue('先说'), end: start + 600 }, { ...cue('后说'), start: start + 800 },
          ] }],
        };
      });
      return result;
    };
  });
  await start(page, 'toolboxComboTab', 'srt');
  const groups = page.locator('.review-passage[data-group]');
  const inspect = page.locator('#reviewInspect');
  await expect(page.locator('#reviewOutputHint')).toContainText('SRT');
  await page.locator('#reviewRisk').click();
  await expect(groups).toHaveCount(1);
  await expect(groups).toContainText('15 秒');
  await expect(page.locator('#reviewDetail')).toContainText('开场');
  await expect(page.locator('#reviewDetail')).toContainText('3.5 kg');
  await page.locator('#reviewEdit').click();
  await page.locator('.review-input').fill('约 15 秒');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'ai_review_ready' }));
  await expect.poll(() => page.evaluate(() => window.heartbeat.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.heartbeat.at(-1))).toEqual({
    payload: { knownReviewId: await page.evaluate(() => window.reviewToken) },
    keys: ['ok', 'pending', 'reviewId', 'unchanged'],
  });
  await expect(page.locator('.review-input')).toHaveValue('约 15 秒');
  await inspect.selectOption('numbers');
  await expect(groups).toHaveCount(4);
  await expect(page.locator('.review-passage .review-warning')).toHaveCount(1);
  await page.locator('#reviewNext').click();
  await expect(page.locator('[data-group="g2"]')).toHaveAttribute('aria-current', 'true');
  await page.setViewportSize({ width: 320, height: 640 });
  await inspect.selectOption('breaks');
  await expect(groups).toHaveCount(1);
  await expect(groups).toContainText('先说后说');
  await expect(page.locator('#reviewAlternatives')).toBeVisible();
  for (const selector of ['#reviewInspect', '#reviewOutputHint', '#reviewCancel', '#reviewApply']) {
    await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
  }
  expect(await page.locator('#aiReview').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.locator('#reviewRisk').click();
  await expect(inspect).toHaveValue('');
  await expect(page.locator('.review-input')).toHaveValue('约 15 秒');
  await inspect.selectOption('breaks');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  const decisions = await page.evaluate(() => window.reviews[0].answer.decisions);
  expect(decisions).toHaveLength(8);
  expect(decisions[1]).toEqual({ id: 'g1', choice: 'edit', rows: [{ text: '约 15 秒', bold: [], colors: [] }] });
  expect(decisions.filter(d => d.choice === 'keep')).toHaveLength(7);
});

test('adjacent cues share a paragraph and primary controls fit 320px without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 820 });
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = async (method, payload) => {
      const result = await call(method, payload);
      if (method === 'get_ai_review' && result.pending && result.view) {
        for (const group of result.view.groups) group.speaker = 'A';
      }
      return result;
    };
  });
  await start(page);
  await expect(page.locator('#reviewOutputHint')).toBeHidden();
  const paragraph = page.locator('.review-flow').first();
  await expect(paragraph.locator('.review-passage')).toHaveCount(3);
  const boxes = await paragraph.locator('.review-passage').evaluateAll(nodes =>
    nodes.map(el => ({ top: el.offsetTop, left: el.offsetLeft, right: el.offsetLeft + el.offsetWidth })));
  expect(boxes[1].top).toBe(boxes[0].top);
  expect(boxes[1].left - boxes[0].right).toBeGreaterThanOrEqual(8);
  await page.setViewportSize({ width: 1330, height: 900 });
  await page.locator('#reviewEdit').click();
  await expect(page.locator('.review-input').first()).toBeFocused();
  const actions = await page.locator('.review-actions > button').evaluateAll(nodes => nodes.map(node => {
    const { top, left, right } = node.getBoundingClientRect();
    return { top, left, right };
  }));
  expect(actions).toHaveLength(5);
  for (let i = 1; i < actions.length; i++) {
    expect(actions[i].top).toBe(actions[0].top);
    expect(actions[i].left - actions[i - 1].right).toBeGreaterThanOrEqual(8);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.locator('#reviewInspect')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.review-input').first()).toBeFocused();
  await page.locator('#reviewEdit').click();
  await expect(page.locator('.review-input').first()).toBeFocused();
  await page.locator('.review-format').first().scrollIntoViewIfNeeded();
  for (const expanded of [false, true]) {
    await expect(page.locator('#reviewCancel')).toBeInViewport({ ratio: 1 });
    if (expanded) await page.locator('#reviewToolsToggle').click();
    await expect(page.locator('#reviewApply')).toBeInViewport({ ratio: 1 });
    const measurements = await page.locator('#aiReview').evaluate(dialog => {
      const distances = [];
      for (const parent of dialog.querySelectorAll('header, footer, .review-tools, .review-audio, .review-actions, .review-flow, .review-colors, .review-style-actions')) {
        const items = [...parent.querySelectorAll(':scope > button, :scope > select')].filter(el => el.offsetWidth).map(el => el.getBoundingClientRect());
        for (const [i, a] of items.entries()) {
          for (const b of items.slice(i + 1)) distances.push(Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom));
        }
      }
      return { gap: Math.min(...distances), overflow: dialog.scrollWidth - dialog.clientWidth, scroll: dialog.scrollTop };
    });
    expect(measurements.gap).toBeGreaterThanOrEqual(8);
    expect(measurements.overflow).toBe(0);
    expect(measurements.scroll).toBe(0);
  }
  await page.locator('#reviewCancel').click();
});

test('multiline drafts are not flattened, blank protected translations remain accepted', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = async (method, payload) => {
      const result = await call(method, payload);
      if (method === 'get_ai_review' && result.pending && result.view) {
        const [first, , last] = result.view.groups;
        first.suggested[0].text = 'one\ntwo';
        last.locked = true;
        last.source[0].text = last.suggested[0].text = '';
      }
      return result;
    };
  });
  await start(page, 'toolboxLlmTab');
  await page.locator('#reviewEdit').click();
  await expect(page.locator('.review-input')).toHaveValue('one\ntwo');
  await page.locator('.review-input').fill('one\n ');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewError')).not.toBeEmpty();
  await page.locator('.review-input').fill('one two');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewError')).not.toBeEmpty();
  await page.locator('.review-input').fill('first\nsecond');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  const decisions = await page.evaluate(() => window.reviews[0].answer.decisions);
  expect(decisions.map(d => d.choice)).toEqual(['edit', 'accept', 'accept']);
  expect(decisions[0].rows[0].text).toEqual('first\nsecond');
});

test('coloring a repeated word preserves its selected break, Unicode offsets and independent bold', async ({ page }) => {
  await start(page);
  await page.locator('#reviewAlternatives summary').click();
  await page.locator('[data-alternative="j1"]').click();
  await page.locator('#reviewEdit').click();
  const input = page.locator('#reviewDetail .review-input');
  await expect(input).toHaveCount(1);
  await input.fill('😀词词');
  await input.evaluate(field => field.setSelectionRange(3, 4));
  const bold = page.locator('[data-format="bold"]');
  await bold.click();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  const color = page.locator('.review-format [data-color="#168A69"]');
  await color.click();
  await expect(color).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.review-edit-preview .review-bold')).toHaveText('词');
  await expect(page.locator('.review-edit-preview .review-bold')).toHaveCSS('color', 'rgb(22, 138, 105)');
  await page.locator('[data-format="uncolor"]').click();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await expect(color).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#reviewUndo').click();
  await page.locator('[data-alternative="s1"]').click();
  await expect(page.locator('#reviewRecoverEdit')).toBeFocused();
  await page.locator('#reviewRecoverEdit').click();
  await expect(input).toHaveValue('😀词词');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer.decisions[0])).toEqual({
    id: 'g1', choice: 'edit', alternativeId: 'j1',
    rows: [{ text: '😀词词', styleText: '😀词词', bold: [[2, 3]], colors: [[2, 3, '#168A69']] }],
  });
});

async function startTerms(page) {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    window.termCalls = [];
    runtime.callBackend = async (method, payload) => {
      if (['list_review_terms', 'save_review_term', 'delete_review_term'].includes(method)) {
        window.termCalls.push({ method, payload });
        if (window.termFailure) return { ok: false, code: window.termFailure, detail: 'private error detail' };
      }
      const result = await call(method, payload);
      if (method === 'get_ai_review' && result.pending && result.view) {
        const cue = (text, bold = []) => ({ text, start: 100, end: 1000, bold, colors: [] });
        result.view.groups = [
          { id: 'g1', start: 100, end: 1000, speaker: 'A', changed: true, locked: false,
            source: [cue('欢迎来到阿莫的字幕工做台')], suggested: [cue('欢迎来到阿莫的字幕工作台', [[4, 6]])] },
          ...['g2', 'g3'].map((id, i) => ({ id, start: 1200 + i * 2000, end: 2000 + i * 2000,
            speaker: 'B', changed: false, locked: i === 1, source: [cue('阿莫和阿莫')], suggested: [cue('阿莫和阿莫')] })),
        ];
      }
      return result;
    };
  });
  await start(page);
}

test('a saved spelling is offered across reviews and applied only after preview', async ({ page }, info) => {
  await startTerms(page);
  await page.locator('#reviewTerms summary').click();
  await page.locator('#reviewTermSource').fill('阿莫');
  await page.locator('#reviewTermTarget').fill('阿墨');
  await page.locator('#reviewTermSave').click();
  await page.locator('#reviewTermAuto').check();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#reviewTerms summary')).toContainText('匹配 1 对');
  await page.locator('#reviewTerms summary').click();
  await expect(page.locator('#reviewTermMatches button')).toContainText('阿莫 → 阿墨 ×3');
  await page.locator('#reviewTermMatches button').click();
  await expect(page.locator('#reviewManuscript')).not.toContainText('阿墨');
  await expect(page.locator('.review-terms')).toHaveCSS('gap', '8px');
  await page.locator('#reviewTerms').screenshot({ path: info.outputPath('term-hits.png') });
  await page.locator('#reviewTermApply').click();
  await expect(page.locator('#reviewManuscript')).toContainText('阿墨');
  await expect(page.locator('#reviewManuscript [data-group=g3]')).toContainText('阿莫');
});

test('an edited name plus punctuation cannot offer the discarded model spelling', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = async (method, payload) => {
      const result = await call(method, payload);
      if (method === 'get_ai_review' && result.view) {
        const first = result.view.groups[0];
        first.source = [{ text: '阿莫来了' }];
        first.suggested = [{ text: '阿墨来了' }];
        first.kinds = ['text'];
      }
      return result;
    };
  });
  await start(page);
  await page.locator('#reviewTerms summary').click();
  await expect(page.locator('#reviewTermTarget')).toHaveValue('阿墨');
  await page.locator('#reviewEdit').click();
  await page.locator('.review-input').fill('阿沫来了。');
  await page.locator('#reviewTermSuggest').click();
  await expect(page.locator('#reviewTermSource')).toHaveValue('');
  await expect(page.locator('#reviewTermTarget')).toHaveValue('');
  await expect(page.locator('#reviewTermStatus')).toContainText('手动填写');
  await expect(page.locator('#reviewTermApply')).toBeHidden();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer.decisions[0].rows[0].text)).toBe('阿沫来了。');
});

test('invalid markup restores the hidden group, selects its exact row and allows correction', async ({ page }) => {
  await start(page);
  await page.locator('#reviewEdit').click();
  const row = page.locator('.review-input').nth(1);
  await row.fill('前缀 **Hello** 后缀');
  await page.locator('#reviewSearch').fill('50');
  await expect(row).toHaveCount(0);
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewSearch')).toHaveValue('');
  await expect(page.locator('#reviewError')).toContainText('请删除手写格式标记');
  await expect(row).toBeFocused();
  // Chromium rounds nearest scrolling to pixels while the detail grid uses fractional tracks.
  await expect(row).toBeVisible();
  await expect(row).toBeInViewport({ ratio: 0.99 });
  const visibility = await row.evaluate(input => {
    const detail = input.closest('#reviewDetail');
    const box = detail.getBoundingClientRect(), rect = input.getBoundingClientRect();
    const top = box.top + detail.clientTop, left = box.left + detail.clientLeft;
    const clipped = Math.max(0, top - rect.top, left - rect.left,
      rect.bottom - (top + detail.clientHeight), rect.right - (left + detail.clientWidth));
    const unobstructed = [rect.top + 2, rect.top + rect.height / 2, rect.bottom - 2]
      .every(y => document.elementFromPoint(rect.left + rect.width / 2, y) === input);
    return { clipped, unobstructed };
  });
  expect(visibility.clipped).toBeLessThanOrEqual(1);
  expect(visibility.unobstructed).toBe(true);
  expect(await row.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd))).toBe('**Hello**');
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await row.fill('前缀 Hello 后缀');
  await expect(row).not.toHaveAttribute('aria-invalid', 'true');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer.decisions[0].rows[1].text)).toBe('前缀 Hello 后缀');
});

test('switching away from a matching edit refreshes search and keyboard undo keeps navigation in the manuscript', async ({ page }) => {
  await start(page);
  await page.locator('#reviewEdit').click();
  await page.locator('.review-input').first().fill('独有词');
  await page.locator('#reviewSearch').fill('独有词');
  const first = page.locator('[data-group="g1"]');
  await expect(first).toBeVisible();
  await page.locator('#reviewKeep').click();
  await expect(first).toHaveCount(0);
  await page.locator('#reviewSearch').fill('');
  await first.focus();
  await page.keyboard.press('Control+z');
  await expect(first).toBeFocused();
  await expect(page.locator('.review-input').first()).toHaveValue('独有词');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-group="g2"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  await page.locator('.review-input').first().press('Escape');
  await page.locator('#reviewReturn').click();
  await expect(page.locator('.review-input').first()).toHaveValue('独有词');
  await page.locator('#reviewCancel').click();
});

test('learn a manual correction, preview and undo in scope, save only the explicit pair', async ({ page }) => {
  await startTerms(page);
  await page.locator('#reviewEdit').click();
  const field = page.locator('.review-input');
  await field.fill('欢迎来到阿墨的字幕工作台');
  await expect(page.locator('.review-edit-preview .review-bold')).toHaveCount(0);
  await field.evaluate(input => input.setSelectionRange(4, 6));
  await page.locator('[data-format="bold"]').click();
  await page.locator('#reviewTerms summary').click();
  await expect(page.locator('#reviewTermSource')).toHaveValue('阿莫');
  await expect(page.locator('#reviewTermTarget')).toHaveValue('阿墨');
  await expect(page.locator('#reviewTermCount')).toHaveText(/4.*2.*2/);
  await expect(page.locator('[data-term-group="g2"]')).toContainText('阿墨和阿墨');
  await expect(page.locator('[data-term-group="g3"] .review-term-result')).toHaveCount(0);
  expect(await page.evaluate(() => window.termCalls)).toEqual([]);
  await page.locator('#reviewTermSave').click();
  await expect(page.locator('#reviewTermStored')).toBeVisible();
  await expect(page.locator('[data-group="g2"]')).toContainText('阿莫和阿莫');
  await page.locator('[data-term-group="g2"]').click();
  await expect(page.locator('[data-group="g2"]')).toHaveAttribute('aria-current', 'true');
  await page.locator('#reviewTermApply').click();
  await expect(page.locator('[data-group="g2"]')).toContainText('阿墨和阿墨');
  await expect(page.locator('[data-group="g3"]')).toContainText('阿莫和阿莫');
  await page.locator('#reviewTermUndo').click();
  await expect(page.locator('[data-group="g2"]')).toContainText('阿莫和阿莫');
  await page.locator('#reviewRedo').click();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.termCalls)).toEqual([
    { method: 'save_review_term', payload: { source: '阿莫', target: '阿墨' } },
  ]);
  expect(await page.evaluate(() => window.reviews[0].answer.decisions)).toEqual([
    { id: 'g1', choice: 'edit', rows: [{ text: '欢迎来到阿墨的字幕工作台', styleText: '欢迎来到阿墨的字幕工作台', bold: [[4, 6]], colors: [] }] },
    { id: 'g2', choice: 'edit', rows: [{ text: '阿墨和阿墨', bold: [], colors: [] }] },
    { id: 'g3', choice: 'keep' },
  ]);
});

test('local spelling reuse, compare-and-swap, delete confirmation and cancellation do not replay replacements', async ({ page }) => {
  await startTerms(page);
  await page.locator('#reviewTerms summary').click();
  await page.locator('#reviewTermSource').fill(' 阿莫 ');
  await page.locator('#reviewTermTarget').fill('阿墨');
  await page.locator('#reviewTermSave').click();
  await expect(page.locator('#reviewTermStored')).toBeVisible();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('[data-group="g2"]')).toContainText('阿莫和阿莫');
  await page.locator('#reviewTerms summary').click();
  await expect(page.locator('#reviewTermStored')).toBeHidden();
  expect(await page.evaluate(() => window.termCalls.length)).toBe(1);
  await page.locator('#reviewTermLoad').click();
  await page.locator('#reviewTermStored').selectOption('0');
  await expect(page.locator('#reviewTermSource')).toHaveValue('阿莫');
  await page.locator('#reviewTermTarget').fill('阿默');
  await page.locator('#reviewTermSave').click();
  await expect(page.locator('.review-term-confirm')).toContainText('阿墨');
  await page.locator('#reviewTermDismiss').click();
  expect(await page.evaluate(() => window.termCalls.length)).toBe(2);
  await page.locator('#reviewTermSave').click();
  await page.locator('#reviewTermConfirm').click();
  await page.locator('#reviewTermDelete').click();
  await page.locator('#reviewTermDismiss').click();
  expect(await page.evaluate(() => window.termCalls.length)).toBe(3);
  await page.locator('#reviewTermDelete').click();
  await page.locator('#reviewTermConfirm').click();
  await expect(page.locator('#reviewTermStored')).toBeHidden();
  expect(await page.evaluate(() => window.termCalls.slice(1))).toEqual([
    { method: 'list_review_terms', payload: {} },
    { method: 'save_review_term', payload: { source: '阿莫', target: '阿默', overwrite: true, previous: '阿墨' } },
    { method: 'delete_review_term', payload: { source: '阿莫', target: '阿默', confirmed: true } },
  ]);
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews.map(r => r.answer))).toEqual([{ action: 'cancel' }, { action: 'cancel' }]);
});

test('a late dictionary response cannot populate the next review', async ({ page }) => {
  await startTerms(page);
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = (method, payload) => method === 'list_review_terms'
      ? new Promise(resolve => { window.releaseTerms = () => resolve({ ok: true, terms: [{ source: 'ORCA', target: 'Orca' }] }); })
      : call(method, payload);
  });
  await page.locator('#reviewTerms summary').click();
  await page.locator('#reviewTermLoad').click();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await page.locator('#reviewTerms summary').click();
  await page.evaluate(() => window.releaseTerms());
  await expect(page.locator('#reviewTermStored')).toBeHidden();
  await expect(page.locator('#reviewTermStored option')).toHaveCount(0);
  await expect(page.locator('#reviewTermSource')).toHaveValue('工做');
  await page.locator('#reviewCancel').click();
});

test('legacy number and unit pairs cannot be loaded, previewed or saved', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = (method, payload) => method === 'list_review_terms'
      ? Promise.resolve({ ok: true, terms: [
        { source: 'one', target: 'two' }, { source: 'ｈｏｕｒ', target: 'minute' },
        { source: '三秒钟', target: '三秒' }, { source: 'GPT-6', target: 'GPT 6' },
      ] }) : call(method, payload);
  });
  await startTerms(page);
  await page.locator('#reviewTerms summary').click();
  await page.locator('#reviewTermLoad').click();
  await expect(page.locator('#reviewTermInactive')).toBeHidden();
  const stored = page.locator('#reviewTermStored');
  await expect(stored.locator('option')).toHaveCount(2);
  await stored.selectOption('0');
  await expect(page.locator('#reviewTermSource')).toHaveValue('GPT-6');
  await expect(page.locator('#reviewTermTarget')).toHaveValue('GPT 6');
  await page.locator('#reviewTermSource').fill('one');
  await page.locator('#reviewTermTarget').fill('two');
  await page.locator('#reviewTermPreview').click();
  await expect(page.locator('#reviewTermStatus')).toContainText('数字或单位');
  await expect(page.locator('#reviewTermApply')).toBeHidden();
  await expect(page.locator('#reviewTermDelete')).toBeHidden();
  await page.locator('#reviewTermSave').click();
  expect(await page.evaluate(() => window.termCalls)).toEqual([{ method: 'list_review_terms', payload: {} }]);
  await page.locator('#reviewCancel').click();
});

test('inactive pairs stay outside spelling and require confirmation of the exact selected pair', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    const terms = [{ source: '阿莫', target: '阿墨' }];
    const inactiveTerms = [{ source: 'one', target: 'two' }, { source: 'ｈｏｕｒ', target: 'minute' }];
    runtime.callBackend = async (method, payload) => {
      if (method === 'list_review_terms') return { ok: true, terms, inactiveTerms };
      if (method === 'delete_review_term') return { ok: true, terms, inactiveTerms: inactiveTerms.slice(0, 1) };
      return call(method, payload);
    };
  });
  await startTerms(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('#reviewTerms summary').click();
  const toggle = page.locator('#reviewTermInactive'), picker = page.locator('#reviewTermInactiveStored');
  const remove = page.locator('#reviewTermInactiveDelete'), yes = page.locator('#reviewTermConfirm');
  await expect(toggle).toBeHidden();
  await page.locator('#reviewTermLoad').click();
  await expect(page.locator('#reviewTermStored option')).toHaveCount(2);
  await page.locator('#reviewTermStored').selectOption('0');
  await expect(toggle).toContainText('失效词对（2）');
  await expect(picker).toBeHidden();
  await toggle.click();
  await expect(remove).toBeDisabled();
  await picker.selectOption('0');
  await remove.click();
  await expect(page.locator('.review-term-confirm')).toContainText('one → two');
  await page.locator('#reviewTermDismiss').click();
  await expect(yes).toHaveCount(0);
  await remove.click();
  await picker.selectOption('1');
  await expect(yes).toHaveCount(0);
  await remove.click();
  await toggle.click();
  await expect(yes).toHaveCount(0);
  await toggle.click();
  await expect(remove).toBeDisabled();
  await picker.selectOption('1');
  await remove.click();
  await expect(page.locator('.review-term-confirm')).toContainText('ｈｏｕｒ → minute');
  await expect(page.locator('#reviewTermSource')).toHaveValue('阿莫');
  await expect(page.locator('#reviewTermTarget')).toHaveValue('阿墨');
  expect(await page.evaluate(() => window.termCalls)).toEqual([{ method: 'list_review_terms', payload: {} }]);
  const gap = await page.locator('.review-term-confirm .review-style-actions').evaluate(actions => {
    const [a, b] = [...actions.children].map(el => el.getBoundingClientRect());
    return Math.max(b.left - a.right, b.top - a.bottom);
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  expect(await page.locator('#reviewDetail').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(page.locator('#reviewApply')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#reviewCancel')).toBeInViewport({ ratio: 1 });
  await yes.click();
  await expect(toggle).toContainText('失效词对（1）');
  await expect(picker).toBeHidden();
  await expect(page.locator('#reviewTermStored option')).toHaveCount(2);
  expect(await page.evaluate(() => window.termCalls.slice(1))).toEqual([
    { method: 'delete_review_term', payload: { source: 'ｈｏｕｒ', target: 'minute', confirmed: true } },
  ]);
  await page.locator('#reviewCancel').click();
});

test('inactive-only dictionaries reject overwrites, clear stale selections and hide after last deletion', async ({ page }) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, call = runtime.callBackend;
    runtime.callBackend = async (method, payload) => {
      if (method === 'list_review_terms') return { ok: true, terms: [], inactiveTerms: [{ source: 'GPT-6', target: 'GPT 7' }] };
      if (method === 'delete_review_term') return { ok: true, terms: [] };
      return call(method, payload);
    };
  });
  await startTerms(page);
  await page.locator('#reviewTerms summary').click();
  const load = page.locator('#reviewTermLoad'), toggle = page.locator('#reviewTermInactive');
  async function selectAndDelete(failure) {
    await load.click();
    await expect(page.locator('#reviewTermStored')).toBeHidden();
    await expect(page.locator('#reviewTermStatus')).toContainText('仅有失效词对');
    await toggle.click();
    await page.locator('#reviewTermInactiveStored').selectOption('0');
    await page.locator('#reviewTermInactiveDelete').click();
    await page.evaluate(code => { window.termFailure = code; }, failure);
    await page.locator('#reviewTermConfirm').click();
    await page.evaluate(() => { window.termFailure = ''; });
    await expect(toggle).toBeHidden();
  }
  await load.click();
  await page.locator('#reviewTermSource').fill('GPT-6');
  await page.locator('#reviewTermTarget').fill('GPT 6');
  await page.locator('#reviewTermSave').click();
  await expect(page.locator('#reviewTermStatus')).toContainText('只能逐条删除');
  await expect(page.locator('#reviewTermConfirm')).toHaveCount(0);
  expect(await page.evaluate(() => window.termCalls.length)).toBe(1);
  await selectAndDelete('stale');
  await expect(page.locator('#reviewTermStatus')).toContainText('重新读取');
  await selectAndDelete('');
  await expect(page.locator('#reviewTermStatus')).toContainText('已从本机删除');
  await expect(page.locator('#reviewTermSource')).toHaveValue('GPT-6');
  await expect(page.locator('#reviewTermTarget')).toHaveValue('GPT 6');
  await page.locator('#reviewCancel').click();
});

test('dictionary rejects numeric changes, cycles and stale deletion, with narrow controls reachable', async ({ page }) => {
  await startTerms(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('#reviewTerms summary').click();
  const save = async (source, target) => {
    await page.locator('#reviewTermSource').fill(source);
    await page.locator('#reviewTermTarget').fill(target);
    await page.locator('#reviewTermSave').click();
    await expect(page.locator('#reviewTermStatus')).not.toBeEmpty();
  };
  await save('GPT-6', 'GPT 7');
  expect(await page.evaluate(() => window.termCalls)).toEqual([]);
  await save('阿莫', '阿墨');
  await save('阿墨', '阿莫');
  await expect(page.locator('#reviewTermStored option')).toHaveCount(2);
  await page.locator('#reviewTermStored').selectOption('0');
  await page.evaluate(() => { window.termFailure = 'stale'; });
  await page.locator('#reviewTermDelete').click();
  await page.locator('#reviewTermConfirm').click();
  await expect(page.locator('#reviewTermDelete')).toBeHidden();
  await page.evaluate(() => { window.termFailure = 'storage_error'; });
  await page.locator('#reviewTermLoad').click();
  await expect(page.locator('#reviewTermStatus')).not.toBeEmpty();
  await expect(page.locator('#reviewTermStatus')).not.toContainText('private error detail');
  const gap = await page.locator('#reviewTerms .review-style-actions').first().evaluate(actions => {
    const [a, b] = [...actions.children].map(el => el.getBoundingClientRect());
    return Math.max(b.left - a.right, b.top - a.bottom);
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#reviewApply')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#reviewCancel')).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#reviewDetail').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.locator('#reviewCancel').click();
});

test('whole manuscript color preview is undoable and skips unreviewed risks', async ({ page }) => {
  await start(page);
  await page.locator('#reviewHighlights summary').click();
  await page.locator('#reviewHighlights [data-color="#235CD1"]').click();
  await page.locator('#reviewPaintAll').click();
  const styled = page.locator('.review-passage[data-group="g1"] .review-bold').first();
  await expect(styled).toHaveCSS('color', 'rgb(35, 92, 209)');
  await page.locator('#reviewUndo').click();
  await expect(styled).not.toHaveCSS('color', 'rgb(35, 92, 209)');
  await page.locator('#reviewRedo').click();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  const decisions = await page.evaluate(() => window.reviews[0].answer.decisions);
  expect(decisions[0].rows[0].colors).toEqual([[2, 4, '#235CD1']]);
  expect(decisions[1]).toEqual({ id: 'g2', choice: 'keep' });
});

async function startCleanup(page) {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    for (const provider of runtime.config.postprocessProviders) {
      Object.assign(provider, { verified: true, apiKeyRequired: false, hasModel: true, hasBaseUrl: true });
    }
    const call = runtime.callBackend;
    window.cleanupCalls = [];
    runtime.callBackend = (method, payload) => {
      if (method === 'get_config' && payload?.postprocessOnly) return { postprocessProviders: structuredClone(runtime.config.postprocessProviders) };
      if (method === 'run_ai_cleanup') window.cleanupCalls.push([payload.manualReview, payload.reviewEnabled]);
      return call(method, payload);
    };
  });
  await start(page, 'toolboxCleanupTab');
  expect(await page.evaluate(() => window.cleanupCalls)).toEqual([[true, false]]);
}

test('cleanup keeps everything by default, including review-only groups', async ({ page }) => {
  await startCleanup(page);
  await expect(page.locator('#reviewCutSelect')).not.toBeChecked();
  for (const id of ['reviewEdit', 'reviewBulk', 'reviewAccept']) await expect(page.locator('#' + id)).toBeHidden();
  await page.locator('.review-passage[data-group="g3"]').click();
  await expect(page.locator('#reviewCutSelect')).toBeHidden();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await expect(page.locator('#reviewCutConfirm')).toBeHidden();
  expect(await page.evaluate(() => window.reviews[0].answer)).toEqual({
    action: 'apply', decisions: ['g1', 'g2', 'g3'].map(id => ({ id, choice: 'keep' })),
  });
});

test('cleanup requires a second confirmation and permits reverting individual cuts', async ({ page }) => {
  await startCleanup(page);
  const cut = page.locator('#reviewCutSelect');
  await expect(page.locator('#reviewDetail')).toContainText('2000');
  await cut.check();
  await expect(page.locator('[data-group="g1"] .review-line')).toHaveText('今天我们开始吧');
  await page.locator('#reviewNext').click();
  await expect(cut).not.toBeChecked();
  await cut.check();
  await expect(page.locator('[data-group="g2"] del')).toHaveText('这句重来一次');
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewCutBack')).toBeFocused();
  await expect(page.locator('#reviewCutList section')).toHaveCount(2);
  await page.mouse.click(4, 4);
  await expect(page.locator('#reviewCutConfirm')).toBeHidden();
  await expect(page.locator('#aiReview')).toBeVisible();
  await expect(cut).toBeChecked();
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await page.locator('#reviewApply').click();
  await page.locator('#reviewCutBack').click();
  expect(await page.evaluate(() => window.reviews)).toEqual([]);
  await expect(cut).toBeChecked();
  await page.locator('#reviewKeep').click();
  await expect(cut).not.toBeChecked();
  await page.locator('#reviewUndo').click();
  await expect(cut).toBeChecked();
  await page.locator('#reviewPrevious').click();
  await cut.uncheck();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#reviewCutList section')).toHaveCount(1);
  await expect(page.locator('#reviewCutList')).toContainText('这句重来一次');
  await page.locator('#reviewConfirmCuts').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews.map(r => r.answer))).toEqual([{
    action: 'apply', confirmCuts: true, decisions: [
      { id: 'g1', choice: 'keep' }, { id: 'g2', choice: 'accept' }, { id: 'g3', choice: 'keep' },
    ],
  }]);
});

test('cleanup markers and cancellation never confirm selected cuts', async ({ page }) => {
  await startCleanup(page);
  await page.locator('#reviewCutSelect').check();
  await page.locator('#reviewApply').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#reviewCutConfirm')).toBeHidden();
  await page.locator('#reviewMarkers').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  await page.locator('#runLlmPostprocess').click();
  await page.locator('#reviewCutSelect').check();
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
  expect(await page.evaluate(() => window.reviews.map(r => r.answer))).toEqual([{ action: 'markers' }, { action: 'cancel' }]);
});

test('local audio stops on navigation and collapse, and is released at review end', async ({ page }) => {
  await startCleanup(page);
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.reviewPlayer = this;
      this.addEventListener('playing', () => { window.reviewPlaying = true; }, { once: true });
      return play.call(this);
    };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = file => (window.reviewObjectURL = create(file));
    URL.revokeObjectURL = url => {
      if (url === window.reviewObjectURL) window.reviewReleased = true;
      revoke(url);
    };
  });
  // Silent 8 kHz PCM, entirely in memory.
  const buffer = Buffer.alloc(44 + 80000, 128);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(8000, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  const stale = page.waitForEvent('filechooser');
  await page.locator('#reviewPickMedia').click();
  await page.locator('#reviewNext').click();
  await page.locator('#reviewPrevious').click();
  await (await stale).setFiles({ name: 'stale.wav', mimeType: 'audio/wav', buffer });
  await expect(page.locator('#reviewPlay')).toBeDisabled();
  expect(await page.locator('#reviewMedia').evaluate(el => el.files.length)).toBe(0);
  const selected = page.waitForEvent('filechooser');
  await page.locator('#reviewPickMedia').click();
  await (await selected).setFiles({ name: 'local.wav', mimeType: 'audio/wav', buffer });
  expect(await page.evaluate(() => Boolean(window.reviewPlayer))).toBe(false);
  await page.locator('#reviewPlay').click();
  await expect.poll(() => page.evaluate(() => window.reviewPlaying)).toBe(true);
  expect(await page.evaluate(() => window.reviewPlayer.currentTime)).toBeGreaterThanOrEqual(1.19);
  await expect(page.locator('#reviewStop')).toBeEnabled();
  await page.locator('#reviewNext').click();
  await expect(page.locator('#reviewStop')).toBeDisabled();
  expect(await page.evaluate(() => window.reviewPlayer.paused)).toBe(true);
  await page.locator('#reviewPlay').click();
  await expect.poll(() => page.evaluate(() => window.reviewPlayer.paused)).toBe(false);
  await page.locator('#reviewCollapse').click();
  expect(await page.evaluate(() => window.reviewPlayer.paused)).toBe(true);
  await page.locator('#reviewReturn').click();
  await expect(page.locator('#reviewStop')).toBeDisabled();
  await expect(page.locator('#reviewPlay')).toBeEnabled();
  await page.locator('#reviewCancel').click();
  await expect.poll(() => page.evaluate(() => window.reviewReleased)).toBe(true);
  expect(await page.evaluate(() => JSON.stringify(window.reviews))).not.toContain('local.wav');
});

test('bold incompatibility is reported before either type of transcription starts', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const runtime = window.MAWLauncher;
    const calls = [];
    const plan = { enabled: true, manualReview: true, reviewBold: true };
    runtime.callBackend = async method => {
      calls.push(method);
      return { ok: false, errors: [{ field: 'autoReviewBold', message: 'incompatible steps' }] };
    };
    const single = await runtime.startBackgroundTask('start_transcription', { autoPostprocess: plan });
    const batch = await runtime.startBackgroundTask('start_batch_transcription', { settings: { autoPostprocess: plan } });
    const name = runtime.autoStepLabel('combo', { proofread: true, resegment: false, bold: true });
    return { calls, single, batch, name, bold: runtime.translate('combo_bold'), breaks: runtime.translate('combo_resegment') };
  });
  expect(results.calls).toEqual(['validate_postprocess_plan', 'validate_postprocess_plan']);
  for (const result of [results.single, results.batch]) expect(result).toMatchObject({ ok: false, detail: 'incompatible steps' });
  expect(results.name).toContain(results.bold);
  expect(results.name).not.toContain(results.breaks);
});

test('batch SRT hints follow explicit manual review before starting and in the live workbench', async ({ page }) => {
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoManualReview').check();
  await page.locator('#navBatch').click();
  const hint = page.locator('#batchReviewSrtHint');
  await expect(hint).toBeHidden();
  await page.locator('#batchSrtOnly').check();
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('仅改文字时只生成 SRT');
  const gap = await hint.evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#batchSrtOnly').uncheck();
  await expect(hint).toBeHidden();
  await page.locator('#batchSrtOnly').check();
  await page.locator('#navTranscribe').click();
  await page.locator('#autoManualReview').uncheck();
  await page.locator('#navBatch').click();
  await expect(hint).toBeHidden();
  await page.locator('#navTranscribe').click();
  await page.locator('#autoManualReview').check();
  await page.locator('#navBatch').click();
  await expect(hint).toBeVisible();
  await page.evaluate(() => window.MAWLauncher.startBackgroundTask('start_batch_transcription', {
    items: [{ id: 'sample', mediaPath: 'sample.wav' }],
    settings: { batchSrtOnly: true, autoPostprocess: { enabled: true, manualReview: true, steps: [{ id: 'proofread', enabled: true }] } },
  }));
  await expect(page.locator('#reviewOutputHint')).toContainText('还会另存工程');
  await page.locator('#reviewCancel').click();
  await expect(page.locator('#aiReview')).toBeHidden();
});

test('one combined review occupies one progress row and preserves both switches', async ({ page }, info) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    for (const provider of runtime.config.postprocessProviders) {
      Object.assign(provider, { verified: true, apiKeyRequired: false, hasModel: true, hasBaseUrl: true });
    }
    runtime.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' });
  });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('fixture');
  await page.locator('#asrModelDone').click();
  for (const id of ['autoPostprocessEnabled', 'autoStepProofread', 'autoStepResegment', 'autoManualReview', 'autoReviewBold']) {
    await page.locator('#' + id).check();
    if (id.startsWith('autoStep')) await page.locator('#postprocessSheetDone').click();
  }
  const options = page.locator('#autoPostprocessCard .review-options');
  await expect(page.locator('#autoExecutionPreview')).toContainText('AI 校对 + 重新断句 + 加粗关键词 → 人工核验');
  const gaps = await options.evaluate(el => [...el.children].slice(1).map(item =>
    item.getBoundingClientRect().top - item.previousElementSibling.getBoundingClientRect().bottom));
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await options.screenshot({ path: info.outputPath('review-options.png') });
  await page.locator('#start').click();
  await expect(page.locator('#aiReview')).toBeVisible();
  await page.locator('#reviewCollapse').click();
  await expect(page.locator('#asrStepCount')).toHaveText('第 1 / 1 步');
  await expect(page.locator('.asr-step-run')).toHaveCount(1);
  await expect(page.locator('.asr-step-run [aria-current=step]')).toContainText('加粗关键词');
  await expect(options).toBeHidden();
  await page.locator('#autoPostprocessCard').screenshot({ path: info.outputPath('combined-progress.png') });
  await page.screenshot({ path: info.outputPath('combined-running.png') });
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.locator('#reviewReturn')).toBeInViewport();
  const returnGap = () => page.evaluate(() =>
    document.querySelector('#stop').getBoundingClientRect().top -
    document.querySelector('#reviewReturn').getBoundingClientRect().bottom);
  expect(await returnGap()).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('combined-narrow.png') });
  await page.locator('#asrExpandTask').click();
  expect(await returnGap()).toBeGreaterThanOrEqual(8);
  await page.locator('#asrExpandTask').click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('#reviewReturn').click();
  await page.locator('#reviewApply').click();
  await expect(page.locator('#transcriptionResultTitle')).toContainText('1/1 完成');
  await expect(page.locator('#transcriptionResultChain')).toContainText('AI 组合处理');
  await expect(page.locator('#autoStepProofread')).toBeChecked();
  await expect(page.locator('#autoStepResegment')).toBeChecked();
  await expect(options).toBeVisible();
});

test('automatic plan enables emphasis only with manual review and a compatible step', async ({ page }) => {
  await page.locator('#navTranscribe').click();
  const plan = () => page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload());
  expect(await plan()).toMatchObject({ manualReview: false, reviewBold: false });
  await page.evaluate(() => {
    for (const provider of window.MAWLauncher.config.postprocessProviders) {
      Object.assign(provider, { verified: true, apiKeyRequired: false, hasModel: true, hasBaseUrl: true });
    }
  });
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoManualReview').check();
  await expect(page.locator('#autoReviewBold')).toBeHidden();
  await page.locator('#autoStepProofread').check();
  await page.locator('#postprocessSheetDone').click();
  await page.locator('#autoReviewBold').check();
  expect(await plan()).toMatchObject({ manualReview: true, reviewBold: true });
  await page.locator('#autoManualReview').uncheck();
  expect(await plan()).toMatchObject({ manualReview: false, reviewBold: false });
});
