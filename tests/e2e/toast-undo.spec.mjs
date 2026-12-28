import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { disableOnboarding, findFreePort, cleanupTempDir, importProject, generateWaveformPayload, generateWav, makeTempDir, startServer } from './helpers.mjs';

let root;
let server;
let projectPath;
const one = '风掠过堤岸', two = '风穿过旧街', three = '镜头停在这里';
const cue = (id, start, end, text, extras = {}) => ({ id, start, end, text, ...extras });
const sticker = { name: '样例星星', filename: 'test-star.png', rel: 'test-star.png', start: 1200, end: 3450 };
const color = { name: 'red', value: '#df5d67', start: 600, end: 2900 };

function syntheticProject() {
  return {
    segments: [
      cue('sample-main-first', 600, 1300, one, { color, items: [{start:600,end:1300,text:one}] }),
      cue('sample-main-second', 2100, 2900, two, {color_ref:{name:'red',headIdx:0}, items:[{start:2100,end:2900,text:two}]}),
      cue('sample-main-third', 4800, 5500, three),
    ],
    multi_subtitle: { schema:'moy.asr.multi_subtitle.v1', enabled:true, display_mode:'both', active_track_id:'sample-secondary',
      tracks:[{ id:'sample-secondary', name:'测试副轨', segments:[
        cue('sample-secondary-first',600,1300,'A breeze through the harbor'),
        cue('sample-secondary-second',3550,3900,'Two islands'),
        cue('sample-secondary-third',6900,7600,'After sunset'),
      ] }],
      bindings:[{ id:'sample-binding', track_id:'sample-secondary', main_segment_ids:['sample-main-first'], extension_segment_ids:['sample-secondary-first'] }] },
    overlay_track: { enabled:true, segments:[
      cue('sample-overlay-first',1200,1900,'试片标记',{sticker}),
      cue('sample-overlay-second',3050,3450,'下一处画面',{sticker_ref:{name:'样例星星',headIdx:0}}),
    ] },
  };
}

test.beforeEach(async ({page}) => {
  root=makeTempDir('toast-undo');
  projectPath=join(root,'demo.mosp');
  const mediaPath = join(root, 'sample.wav');
  generateWav(mediaPath, 12);
  const project = importProject({media:mediaPath, waveform:generateWaveformPayload(12000), ...syntheticProject()}).project;
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  server=await startServer(projectPath,mediaPath,await findFreePort());
  await disableOnboarding(page, {skipNewFeatures:true});
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
    autoSaveProject:false, projectBackupEnabled:false, theme:'dark',
  })));
  await page.goto(server.url);
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toContainText(one);
  await page.evaluate(() => {
    if(MaweTimeline.timelineIsFrameMode()) MaweTimeline.setTimelineTimebase({unit:'milliseconds'});
  });
});

test.afterEach(async ({}) => { await server?.stop(); server=undefined; cleanupTempDir(root); });

async function selectMain(page, indexes) {
  // Use the normal selection model to keep fixtures independent of click-to-play settings.
  // The destructive command, its confirmation, and Undo still use the visible controls.
  await page.evaluate(indices => {
    MaweSelection.selectOnly(indices[0]);
    MaweSelection.addManyToSelection(indices.slice(1));
  }, indexes);
}

const menu = page => page.locator('#ctxmenu');
const notice = (page,text) => page.locator('.hint-card').filter({hasText:text}).last();
const projectTruth = page => page.evaluate(() => MaweState.segmentsFingerprint());
const exactUndo = toast => toast.locator('.hint-undo');
test('批量平移：只在真正成功时显示按钮，原时间和跟随副轨一起还原', async ({page}) => {
  const before=await projectTruth(page);
  await selectMain(page,[0,1]);
  await page.locator('.cue[data-idx="0"] .text').first().click({button:'right'});
  await menu(page).locator('.word-timing-advanced .ctxmenu-submenu-toggle').click();
  await menu(page).getByText('调整时间…',{exact:true}).click();
  await page.locator('#subtitle-time-offset-ms').fill('75');
  await page.locator('#subtitle-time-offset-apply').click();
  const toast=notice(page,'已将 3 条字幕平移 +75 ms');
  await expect(exactUndo(toast)).toBeEnabled();
  await toast.hover({position:{x:13,y:17}});
  await expect.poll(()=>page.evaluate(()=>AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0,2).map(cue=>cue.start))).toEqual([675,2175]);
  await exactUndo(toast).click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
  await selectMain(page,[0,1]);
  await page.locator('.cue[data-idx="0"] .text').first().click({button:'right'});
  await menu(page).locator('.word-timing-advanced .ctxmenu-submenu-toggle').click();
  await menu(page).getByText('调整时间…',{exact:true}).click();
  await page.locator('#subtitle-time-offset-ms').fill('0');
  await page.locator('#subtitle-time-offset-apply').click();
  await expect(notice(page,'偏移量为 0').locator('.hint-undo')).toHaveCount(0);
  await expect.poll(()=>projectTruth(page)).toBe(before);
});

async function bulkText(page) {
  await selectMain(page,[0,1]);
  await page.locator('.cue[data-idx="0"] .text').first().click({button:'right'});
  await menu(page).getByText('替换选中字幕…',{exact:true}).click();
  await page.getByRole('textbox',{name:'查找'}).fill('风');
  await page.getByRole('textbox',{name:'替换为'}).fill('雨');
  const confirm=page.locator('#text-process-confirm');
  await expect(confirm).toBeEnabled();
  await confirm.click();
}

test('批量覆盖：还原原文与原字词，随后改字不会被旧提示撤销', async ({page}) => {
  const before=await projectTruth(page);
  await bulkText(page);
  let toast=notice(page,'已应用文本处理：2 条字幕');
  await exactUndo(toast).click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
  await bulkText(page);
  toast=notice(page,'已应用文本处理：2 条字幕');
  const button=await exactUndo(toast).elementHandle();
  await page.locator('.cue[data-idx="2"]').click();
  await page.locator('#cue-panel-text').fill('后来手工写的新字幕');
  await page.locator('#cue-panel-target').click();
  await button.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await expect.poll(()=>page.evaluate(()=>AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(cue=>cue.text)))
    .toEqual(['雨掠过堤岸','雨穿过旧街','后来手工写的新字幕']);
  await page.keyboard.press('Control+z');
  await expect.poll(()=>page.evaluate(()=>AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(cue=>cue.text)))
    .toEqual(['雨掠过堤岸','雨穿过旧街',three]);
});

test('清除叠加轨表情包与清色：保存组关系，Undo 和普通 Ctrl+Z 各复原原数据', async ({page}) => {
  const before=await projectTruth(page);
  await page.locator('.cue[data-overlay-idx="0"]').click({button:'right'});
  await menu(page).getByText('移除表情包',{exact:true}).click();
  const stickerToast=notice(page,'已清除叠加字幕表情包');
  await expect(exactUndo(stickerToast)).toBeEnabled();
  await stickerToast.hover({position:{x:13,y:17}});
  await expect.poll(()=>page.evaluate(()=>[Boolean(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].sticker_group_id),
    Boolean(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[1].sticker_group_id)])).toEqual([false,true]);
  await exactUndo(stickerToast).click();
  await expect.poll(()=>projectTruth(page)).toBe(before);

  await selectMain(page,[0,1,2]);
  await page.locator('.cue[data-idx="0"] .text').first().click({button:'right'});
  await menu(page).getByText('清除颜色',{exact:true}).click();
  const colorToast=notice(page,'已清除 2 条字幕的颜色');
  await expect(exactUndo(colorToast)).toBeEnabled();
  await exactUndo(colorToast).click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
  await selectMain(page,[0,1]);
  await page.keyboard.press('0');
  await expect(notice(page,'已清除 2 条字幕的颜色')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect.poll(()=>projectTruth(page)).toBe(before);
});

test('实际波形拖动：英文显示真实移动总数，撤销同时还原跟随副轨', async ({page}) => {
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
  await page.locator('[data-waveform-mode="basic"]').click();
  await selectMain(page,[0,1]);
  const before=await projectTruth(page);
  const block=page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(block).toBeVisible();
  const box=await block.boundingBox();
  const pxPerMs=await block.evaluate(el => {
    const row=el.closest('.waveform-row');
    return row.getBoundingClientRect().width/(Number(row.dataset.endMs)-Number(row.dataset.startMs));
  });
  const x=box.x+box.width/2;
  const y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+280*pxPerMs,y,{steps:4});
  await page.mouse.up();
  const undo=exactUndo(notice(page,'Moved 3 subtitles'));
  await expect(undo).toHaveText('Undo');
  await undo.focus();
  const shifts=await page.evaluate(() => [
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start-600, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start-2100,
    MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].start-600,
  ]);
  expect(shifts[0]).toBeGreaterThan(0);
  expect(shifts[0]).toBe(shifts[1]);
  expect(shifts[0]).toBe(shifts[2]);
  await undo.click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
});
