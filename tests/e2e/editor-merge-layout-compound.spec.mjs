import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  importProject, cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload,
  generateWav, makeTempDir, startServer,
} from './helpers.mjs';

const cue = (id, start, end, text) => ({ id, start, end, text });
const tracks = [
  cue('first', 600, 1400, '暮色'),
  cue('second', 1600, 2400, '暮色'),
  cue('center', 2600, 4600, '灯光照亮雨夜'),
  cue('next', 4700, 5400, '回家'),
];
let server, fixture, project;

test.beforeEach(async ({ page }, testInfo) => {
  fixture = makeTempDir('merge-layout-compound');
  const media = generateWav(join(fixture, 'sample.wav'), 8);
  project = join(fixture, 'sample.mosp');
  const englishTracks = testInfo.title.includes('secondary and overlay');
  writeFileSync(project, JSON.stringify(importProject({
    media: '', segments: tracks, waveform: generateWaveformPayload(8000),
    ...(testInfo.title.startsWith('classic single-row') ? { workspace: {
      schema: 'moy.asr.editor.workspace.v1', preset: 'classic', selectedPreset: 'classic', waveformMode: 'basic',
    } } : {}),
    ...(testInfo.title.includes('frame-based') ? { timebase: { unit: 'frames', fps: 25 } } : {}),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      active_track_id: 'translation', tracks: [{id:'translation', name:'Translation', language:'zh',
        segments: [
          cue('ext-a', 600, 1300, englishTracks ? 'Morning' : '清晨'),
          cue('ext-b', 1600, 2400, englishTracks ? 'City wakes' : '城市刚醒'),
          cue('ext-c', 2600, 3400, englishTracks ? 'Time to go' : '出发'),
        ],
      }], bindings: [],
    },
    overlay_track: { enabled: true, segments: [
      cue('overlay-a', 900, 1650, englishTracks ? 'Clear' : '晴'),
      cue('overlay-b', 1800, 3400, englishTracks ? 'Morning walk' : '上午散步'),
      cue('overlay-c', 3600, 4500, englishTracks ? 'Soft breeze' : '微风'),
    ]},
  }).project));
  server = await startServer(project, media, await findFreePort());
  await disableOnboarding(page, { skipNewFeatures: true });
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      autoSaveProject: false, showQuickEditAfterMerge: false, theme: 'dark',
    }));
  });
  await page.goto(server.url, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(page.locator('.cue[data-idx="2"] .text').first()).toHaveText('灯光照亮雨夜');
});
test.afterEach(async () => {
  await server?.stop();
  if (fixture) cleanupTempDir(fixture);
});

const snapshot = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({id, start, end, text}) => ({ id, start, end, text })));
const workspaces = page => page.locator('#workspace-preset');
const menu = page => page.locator('#ctxmenu');
const splitDialog = page => page.locator('#multi-subtitle-split-modal');
const photo = async (page, name) => {
  const dir = process.env.MAW_THREE_SCREENSHOTS;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
  }
};
async function saveAndReadProject(page) {
  // Don't race Windows' atomic replacement with a polling reader. Fail on
  // the first unsuccessful save, then check the exact bytes it committed.
  const saved = page.waitForResponse(response =>
    response.url().endsWith('/api/project') && response.request().method() === 'POST');
  await page.keyboard.press('ControlOrMeta+s');
  expect((await saved).ok()).toBe(true);
  return JSON.parse(readFileSync(project, 'utf8'));
}

async function mergeIdentical(page) {
  await page.locator('.cue[data-idx="0"] .text').first().click();
  await page.locator('.cue[data-idx="1"] .text').first().click({ modifiers: ['Shift'] });
  await page.locator('.cue[data-idx="0"] .text').first().click({ button: 'right' });
  await menu(page).getByText('合并 2 条字幕', { exact: true }).click();
}
test('default dedup preserves the combined range, setting off persists and old join returns', async ({ page }) => {
  const original = await snapshot(page);
  await mergeIdentical(page);
  await expect.poll(() => snapshot(page).then(v => v[0].text)).toBe('暮色');
  const merged = (await snapshot(page))[0];
  expect([merged.start, merged.end]).toEqual([original[0].start, original[1].end]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => snapshot(page)).toEqual(original);
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-split-merge').click();
  await expect(page.locator('#merge-identical-captions')).toBeChecked();
  await page.locator('#merge-identical-captions').uncheck();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await mergeIdentical(page);
  await expect.poll(() => snapshot(page).then(v => v[0].text)).toBe('暮色暮色');
});

test('panel visibility keeps dragged grid proportions through save, switch and reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  const workspace = await page.locator('#editor-workspace').boundingBox();
  const drag = async (selector, x, y) => {
    const box = await page.locator(selector).boundingBox();
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(x ?? startX, y ?? startY, { steps: 5 });
    await page.mouse.up();
  };
  await drag('#layout-resizer-v', workspace.x + workspace.width * 0.6);
  await drag('#layout-resizer-h1', null, workspace.y + workspace.height * 0.36);
  await drag('#layout-resizer-h2', null, workspace.y + workspace.height * 0.65);
  const layout = () => page.evaluate(() => MaweCoreState.waveformEditor.getLayoutData());
  const grid = await layout();
  expect(grid.columnPercent).toBeCloseTo(60, 1);
  expect(grid.rows[0]).toBeCloseTo(36, 1);
  expect(grid.rows[1]).toBeCloseTo(29, 1);
  const player = page.locator('[data-dock-module="player"]');
  const original = await player.boundingBox();
  const checkWidth = async () => {
    // The tree places half its 7px divider on either side of the split.
    expect(Math.abs((await player.boundingBox()).width - original.width)).toBeLessThan(4);
  };
  const summary = page.locator('#layout-visible-control summary');
  const panel = page.locator('[data-layout-visible="panel"]');
  await summary.click();
  await panel.uncheck();
  await checkWidth();
  await panel.check();
  await checkWidth();
  expect((await layout()).preset).toBe('wave-right');
  const { tree } = await layout();
  expect(tree.ratio).toBeCloseTo(60, 1);
  expect(tree.children[0].ratio).toBeCloseTo(36, 1);
  expect(tree.children[0].children[1].ratio).toBeCloseTo(100 * 29 / 64, 1);
  await summary.click();
  if (!(await page.locator('#workspace-save-as').isVisible())) await page.locator('#layout-edit-toggle').click();
  page.once('dialog', dialog => dialog.accept('分栏'));
  await page.locator('#workspace-save-as').click();
  await expect(workspaces(page)).toHaveValue('saved:分栏');
  await workspaces(page).selectOption('classic');
  await expect.poll(async () => (await layout()).tree).not.toEqual(tree);
  const activated = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.request().postData()?.includes('activeWorkspaceName')
    && response.request().postDataJSON().activeWorkspaceName === '分栏');
  await workspaces(page).selectOption('saved:分栏');
  expect((await activated).ok()).toBe(true);
  await checkWidth();
  await page.reload();
  await expect(workspaces(page)).toHaveValue('saved:分栏');
  expect((await layout()).tree).toEqual(tree);
  await checkWidth();

  // A later custom resize must win over the original grid percentages.
  await drag('.free-layout-root > .layout-split > .layout-split-divider', workspace.x + workspace.width * 0.5);
  await summary.click();
  await panel.uncheck();
  await panel.check();
  expect((await layout()).tree.ratio).toBeCloseTo(50, 1);
});

test('classic single-row renderer returns after showing the last hidden section, undo and reopen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1050 });
  const root = page.locator('#editor-workspace');
  const toggle = async (name, visible) => {
    const menu = page.locator('#layout-visible-control');
    if (!await menu.evaluate(el => el.open)) await menu.locator('summary').click();
    await menu.locator('[data-layout-visible="' + name + '"]').setChecked(visible);
    await page.keyboard.press('Escape');
  };
  const classic = async () => {
    await expect(workspaces(page)).toHaveValue('classic');
    await expect(root).toHaveClass(/layout-classic/);
    await expect(root).toHaveClass(/waveform-basic/);
    const wave = root.locator(':scope > .waveform-pane');
    const cues = root.locator(':scope > .cues-container');
    await expect(wave).toBeVisible();
    await expect(wave).toHaveCSS('flex-basis', '156px');
    const bounds = await wave.boundingBox();
    expect(bounds.height).toBeCloseTo(156, 0);
    expect((await cues.boundingBox()).y - bounds.y - bounds.height).toBeGreaterThanOrEqual(8);
    await expect(root.locator('.free-layout-root')).toHaveCount(0);
  };
  await classic();
  await toggle('player', false);
  await toggle('panel', false);
  await toggle('player', true);
  await expect(root.locator('.current-cue-panel')).toBeHidden();
  await toggle('panel', true);
  await classic();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(root.locator('.current-cue-panel')).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await classic();
  await toggle('panel', false);
  expect((await saveAndReadProject(page)).workspace)
    .toMatchObject({ preset: 'classic', selectedPreset: 'classic', waveformMode: 'basic', hiddenModules: ['panel'] });
  await page.reload();
  await expect(root.locator('.current-cue-panel')).toBeHidden();
  await toggle('panel', true);
  await classic();
  await photo(page, 'classic-restored');
});

test('resizing a temporary split with a section hidden keeps the deliberate custom ratio', async ({ page }) => {
  const summary = page.locator('#layout-visible-control summary');
  const panel = page.locator('[data-layout-visible="panel"]');
  await summary.click();
  await panel.uncheck();
  await summary.click();
  const split = page.locator('.free-layout-root > .layout-split');
  const divider = await split.locator(':scope > .layout-split-divider').boundingBox();
  const root = await split.boundingBox();
  await page.mouse.move(divider.x + divider.width / 2, divider.y + 60);
  await page.mouse.down();
  await page.mouse.move(root.x + root.width * 0.57, divider.y + 60, { steps: 5 });
  await page.mouse.up();
  await summary.click();
  await panel.check();
  await expect(split).toBeVisible();
  const layout = await page.evaluate(() => MaweCoreState.waveformEditor.getLayoutData());
  expect(layout.preset).toBe('custom');
  expect(layout.tree.ratio).toBeCloseTo(57, 0);
});

test('compact grid rows survive entering layout edit mode and restoring its tree', async ({ page }) => {
  await page.evaluate(() => MaweCoreState.waveformEditor.setLayoutData({
    preset: 'wave-right', rows: [15, 10, 75],
  }));
  await page.locator('#layout-edit-toggle').click();
  const tree = await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.setLayoutData(editor.getLayoutData());
    return editor.getLayoutData().tree;
  });
  expect(tree.children[0].ratio).toBe(15);
  expect(tree.children[0].children[1].ratio).toBeCloseTo(100 * 10 / 85);
});

test('panel visibility respects a reversed classic grid and preserves an existing custom tree', async ({ page }) => {
  await page.evaluate(() => MaweCoreState.waveformEditor.setLayoutData({
    preset: 'classic', waveformMode: 'multi', waveformSettings: { side: 'right' }, splitPercent: 64,
  }));
  const toggle = async () => {
    await page.locator('#layout-visible-control summary').click();
    const player = page.locator('[data-layout-visible="player"]');
    await player.uncheck();
    await player.check();
    await page.keyboard.press('Escape');
  };
  await toggle();
  const tree = () => page.evaluate(() => MaweCoreState.waveformEditor.getLayoutData().tree);
  await expect(page.locator('#editor-workspace')).toHaveClass(/layout-classic/);
  const bottom = (await tree()).children[1].children[1];
  expect(bottom.children.map(node => node.id)).toEqual(['cues', 'wave']);
  expect(bottom.ratio).toBe(36);
  await workspaces(page).selectOption('three-fold');
  await expect.poll(async () => (await tree()).direction).toBe('row');
  const custom = await tree();
  await toggle();
  expect(await tree()).toEqual(custom);
});

test('hide three modules, retain one, and restore from saved workspace after switching and reload', async ({ page }) => {
  await photo(page, 'before-layout');
  await page.locator('#layout-visible-control summary').click();
  const gaps = await page.locator('#layout-visible-control label').evaluateAll(labels => {
    const rows = labels.map(label => label.getBoundingClientRect());
    return rows.slice(1).map((row, i) => row.top - rows[i].bottom);
  });
  expect(gaps).toHaveLength(3);
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(8);
  for (const id of ['player', 'panel', 'wave']) {
    await page.locator('[data-layout-visible="' + id + '"]').uncheck();
    await expect(page.locator('[data-dock-module="' + id + '"]')).toBeHidden();
  }
  await expect(page.locator('[data-layout-visible="cues"]')).toBeDisabled();
  await expect(page.locator('[data-dock-module="cues"]')).toBeVisible();
  await photo(page, 'after-layout');
  await page.locator('#layout-visible-control summary').click();
  if (!(await page.locator('#workspace-save-as').isVisible())) await page.locator('#layout-edit-toggle').click();
  page.once('dialog', dialog => dialog.accept('字幕专注'));
  await page.locator('#workspace-save-as').click();
  await expect(workspaces(page)).toHaveValue('saved:字幕专注');
  await workspaces(page).selectOption('classic');
  await expect(page.locator('[data-dock-module="wave"]')).toBeVisible();
  await workspaces(page).selectOption('saved:字幕专注');
  await expect(page.locator('[data-dock-module="wave"]')).toBeHidden();
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(workspaces(page)).toHaveValue('saved:字幕专注');
  await expect(page.locator('[data-dock-module="wave"]')).toBeHidden();
  await expect(page.locator('[data-dock-module="cues"]')).toBeVisible();
});

async function openCompound(page, direction, index = 2) {
  await page.locator('.cue[data-idx="' + index + '"] .text').first().click({ button: 'right' });
  const head = menu(page).getByRole('button', { name: '拆分后合并', exact: true });
  await head.focus();
  await page.keyboard.press('ArrowRight');
  const action = menu(page).getByRole('button', { name: direction === 'previous'
    ? '左半句合并至上一条' : '右半句合并至下一条' });
  return action;
}

test('split then merge each direction with a single undo; no mutation until confirmation', async ({ page }) => {
  const original = await snapshot(page);
  for (const direction of ['previous', 'next']) {
    const option = await openCompound(page, direction);
    await photo(page, 'compound-menu-' + direction);
    await option.click();
    await expect(splitDialog(page)).toBeVisible();
    await expect(page.locator('#multi-subtitle-split-duplicate')).toBeHidden();
    await expect(page.locator('#multi-subtitle-split-auto-submit')).toBeHidden();
    expect(await snapshot(page)).toEqual(original);
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect(splitDialog(page)).toBeHidden();
    const changed = await snapshot(page);
    expect(changed.map(v => v.id)).toEqual(original.map(v => v.id));
    expect(changed[0]).toEqual(original[0]);
    if (direction === 'previous') {
      expect(changed[1].text + changed[2].text).toBe(original[1].text + original[2].text);
      expect(changed[1].end).toBeGreaterThan(original[2].start);
    } else {
      expect(changed[2].text + changed[3].text).toBe(original[2].text + original[3].text);
      expect(changed[3].start).toBeLessThan(original[2].end);
    }
    await page.keyboard.press('Control+z');
    await expect.poll(() => snapshot(page)).toEqual(original);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => snapshot(page)).toEqual(changed);
    await page.keyboard.press('Control+z');
    await expect.poll(() => snapshot(page)).toEqual(original);
  }
  const unavailable = await openCompound(page, 'previous', 0);
  await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
});


test('compound merge preserves split word timing and saved cue IDs; unavailable when bound or styled differently', async ({ page }) => {
  await page.evaluate(() => {
    const center = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2];
    center.items = [...center.text].map((text, i) => ({ start: 2600 + i * 300, end: 2860 + i * 300, text }));
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].assOverride = { scale: 1.35 };
  });
  let action = await openCompound(page, 'next');
  await expect(action).toHaveAttribute('aria-disabled', 'true');
  await expect(action).toHaveAttribute('data-title', '相邻字幕样式或标记不同，无法安全合并');
  await page.mouse.click(100, 40);
  await page.evaluate(() => {
    delete AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].assOverride;
    MaweMultiSubtitleCore.addSubtitleBinding(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2],
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[2]);
  });
  action = await openCompound(page, 'next');
  await expect(action).toHaveAttribute('aria-disabled', 'true');
  await expect(action).toHaveAttribute('data-title', '请先解除相邻字幕的主副绑定');
  await page.mouse.click(100, 40);
  await page.evaluate(() => { MaweMultiSubtitleCore.getMultiSubtitleState().bindings = []; });

  const items = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.flatMap(cue =>
    (cue.items ?? []).map(({start,end,text}) => ({start,end,text})),
  ));
  const before = await items();
  await (await openCompound(page, 'next')).click();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(splitDialog(page)).toBeHidden();
  expect(await items()).toEqual(before);
  const edited = await snapshot(page);
  expect((await saveAndReadProject(page)).tracks.find(t => t.role === 'main').segments.map(v => v.text))
    .toEqual(edited.map(v => v.text));
  await page.reload({waitUntil:'domcontentloaded'});
  await expect.poll(() => snapshot(page)).toEqual(edited);
  expect(await items()).toEqual(before);
});

test('dedup keeps the only timed copy on direct merge and on split into an untimed previous cue', async ({ page }) => {
  const timed = { text: '暮色', start: 1600, end: 2400 };
  await page.evaluate(item => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].items = [item];
  }, timed);
  const read = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
  await mergeIdentical(page);
  expect((await read())[0].items).toMatchObject([timed]);
  await page.keyboard.press('ControlOrMeta+z');
  const left = { text: '灯', start: 2600, end: 3200 };
  await page.evaluate(item => {
    const [, previous, source] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    previous.text = item.text;
    previous.items = [];
    source.text = '灯光';
    source.items = [item, { text: '光', start: 3300, end: 4500 }];
    MaweCuePanel.renderAll();
  }, left);
  await (await openCompound(page, 'previous')).click();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(splitDialog(page)).toBeHidden();
  expect((await read())[1]).toMatchObject({ text: '灯', items: [left] });
});

test('a short secondary word reports an invalid cut without changing subtitles', async ({ page }) => {
  await page.evaluate(() => {
    const cue = MaweMultiSubtitleCore.getActiveExtensionTrack().segments[1];
    cue.text = '甲乙';
    cue.items = [{ text: '甲', start: 1600, end: 1680 }, { text: '乙', start: 1800, end: 2400 }];
    MaweCuePanel.renderAll();
  });
  const before = await page.evaluate(() => MaweState.segmentsFingerprint());
  await page.locator('.multi-dual-cue[data-ext-idx="1"] .multi-cue-column.extension .text').click({ button: 'right' });
  await menu(page).getByRole('button', { name: '拆分后合并', exact: true }).hover();
  await menu(page).getByRole('button', { name: '右半句合并至下一条' }).click();
  await expect(page.locator('#multi-subtitle-split-confirm')).toBeDisabled();
  await expect(splitDialog(page)).toContainText('两侧各留至少 100ms');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => MaweState.segmentsFingerprint())).toBe(before);
  await expect(splitDialog(page)).toBeVisible();
});

test('restoring a legacy or all-hidden workspace keeps the view recoverable', async ({ page }) => {
  await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.setLayoutData({ ...editor.getLayoutData(), hiddenModules: ['player','panel','wave','cues','unknown'] });
  });
  for (const id of ['player', 'panel', 'wave', 'cues']) {
    await expect(page.locator('[data-dock-module="' + id + '"]')).toBeVisible();
  }
  await page.locator('#layout-visible-control summary').click();
  await expect(page.locator('[data-layout-visible]:checked')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(page.locator('#layout-visible-control')).not.toHaveAttribute('open');
});


test('same-track compound edits on secondary and overlay keep cue IDs and survive saving/Undo', async ({ page }) => {
  const read = () => page.evaluate(() => JSON.parse(MaweState.segmentsFingerprint()));
  for (const [selector, track] of [
    ['.multi-dual-cue[data-ext-idx="1"] .multi-cue-column.extension .text', 'extension'],
    ['.overlay-track-cue[data-overlay-idx="1"]', 'overlay'],
  ]) {
    const before = await read();
    await page.locator(selector).click({ button: 'right' });
    await menu(page).getByRole('button', { name: '拆分后合并', exact: true }).hover();
    await menu(page).getByRole('button', { name: '右半句合并至下一条' }).click();
    await expect(splitDialog(page)).toBeVisible();
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect(splitDialog(page)).toBeHidden();
    const after = await read();
    const get = s => s.tracks.find(t => t.role === (track === 'overlay' ? 'overlay' : 'secondary')).segments;
    expect(get(after).map(v => v.id)).toEqual(get(before).map(v => v.id));
    expect(get(after)[1].text).not.toBe(get(before)[1].text);
    expect(get(after)[1].text + ' ' + get(after)[2].text).toBe(get(before)[1].text + ' ' + get(before)[2].text);
    expect(after.tracks.find(t => t.role === 'main')).toEqual(before.tracks.find(t => t.role === 'main'));
    expect(get(await saveAndReadProject(page)).map(v => v.text))
      .toEqual(get(after).map(v => v.text));
    await page.keyboard.press('Control+z');
    await expect.poll(read).toEqual(before);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(read).toEqual(after);
  }
  // Project hydration materializes null color/sticker fields and empty
  // word lists even on untouched cues. Compare the persisted semantics.
  const comparable = project => {
    for (const cues of [
      ...project.tracks.map(t => t.segments),
    ]) {
      for (const cue of cues) {
        for (const key of ['color', 'color_ref', 'sticker', 'sticker_ref']) {
          if (cue[key] == null) delete cue[key];
        }
        if (!cue.items?.length) delete cue.items;
      }
    }
    return project;
  };
  const saved = comparable(await read());
  await page.reload({waitUntil:'domcontentloaded'});
  await expect.poll(() => read().then(comparable)).toEqual(saved);
});

test('frame-based split and merge preserves original frame endpoints and one-step Undo', async ({ page }) => {
  const read = () => page.evaluate(() => ({
    timebase: MaweTimeline.projectTimebase(),
    cues: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({id,start,end,start_frame,end_frame,text}) =>
      ({id,start,end,start_frame,end_frame,text})),
  }));
  const before = await read();
  expect(before.timebase.unit).toBe('frames');
  expect(before.timebase.fps).toBe(25);
  await (await openCompound(page, 'previous')).click();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(splitDialog(page)).toBeHidden();
  const after = await read();
  expect(after.cues.map(c => c.id)).toEqual(before.cues.map(c => c.id));
  expect(after.cues[1].start_frame).toBe(before.cues[1].start_frame);
  expect(after.cues[1].end_frame).toBe(after.cues[2].start_frame);
  expect(after.cues[2].end_frame).toBe(before.cues[2].end_frame);
  expect(after.cues[1].end).toBe(after.cues[1].end_frame * 40);
  await page.keyboard.press('Control+z');
  await expect.poll(read).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(read).toEqual(after);
});

test('direct secondary merge with dedup off preserves both v2 word timestamps', async ({ page }) => {
  const read = () => page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments);
  const original = await page.evaluate(() => {
    const segments = MaweMultiSubtitleCore.getActiveExtensionTrack().segments;
    segments[1].text = segments[0].text;
    for (const cue of segments.slice(0, 2)) cue.items = [{ start: cue.start, end: cue.end, text: cue.text }];
    MaweSettings.updateEditorSettings({ mergeIdenticalCaptions: false, mergeJoinTextWord: ' / ', mergeJoinTextContinuous: ' / ' });
    return segments[0].text;
  });
  const row = i => page.locator('.multi-dual-cue[data-ext-idx="' + i + '"] .multi-cue-column.extension .text');
  await row(0).click();
  await row(1).click({ modifiers:['ControlOrMeta'] });
  await row(0).click({ button:'right' });
  await menu(page).getByText('合并副字幕块', { exact:true }).click();
  await expect.poll(() => read().then(v => v[0].text)).toBe(original + ' / ' + original);
  expect((await read())[0].items).toMatchObject([{start:600, end:1300, text:original}, {start:1600, end:2400, text:original}]);
});


test('a moved source cue is rejected before a stale preview index can attach the wrong split', async ({ page }) => {
  await (await openCompound(page, 'previous')).click();
  await expect(splitDialog(page)).toBeVisible();
  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.unshift({ id:'new-leading', start:200, end:400, text:'前言' }));
  const shifted = await snapshot(page);
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.getByText('字幕已变更，请重新选择拆分点', {exact:true}).last()).toBeVisible();
  expect(await snapshot(page)).toEqual(shifted);
  await expect(splitDialog(page)).toBeVisible();
});
