import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { disableOnboarding, findFreePort, generateProjectJson, generateWaveformPayload, generateWav, makeTempDir, startServer } from './helpers.mjs';

let mediaPath;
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

test.beforeAll(() => {
  const path = makeTempDir('toast-undo-source');
  mediaPath = join(path, 'synthetic-toast-demo.wav');
  generateWav(mediaPath, 12);
});

test.beforeEach(async ({page}) => {
  const root=makeTempDir('toast-undo');
  projectPath=join(root,'demo.json');
  generateProjectJson(projectPath);
  const generated=JSON.parse(readFileSync(projectPath,'utf8'));
  writeFileSync(projectPath, JSON.stringify({...generated, waveform:generateWaveformPayload(12000), ...syntheticProject()}), 'utf8');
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

test.afterEach(async ({}) => { await server?.stop(); server=undefined; });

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
const amounts = page => page.evaluate(() => ({
  main:MaweBoot.DATA.segments.length,
  secondary:MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length,
  bindings:MaweMultiSubtitleCore.getMultiSubtitleState().bindings.length,
}));

async function reopenSavedProject(page) {
  // Closing a standalone editor tab may terminate its server on navigation.
  // Use a fresh process and port so these assertions read the file on disk.
  await server.stop();
  server=await startServer(projectPath,mediaPath,await findFreePort());
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toHaveText(one);
  await expect.poll(()=>amounts(page)).toEqual({main:3,secondary:3,bindings:1});
}

async function bulkDelete(page) {
  await selectMain(page,[0,1]);
  await page.locator('.cue[data-idx="0"] .text').first().click({button:'right'});
  await menu(page).getByText('删除 2 条字幕',{exact:true}).click();
}

async function captureToast(page, toast, filename) {
  const dir = process.env.MAW_TOAST_SCREENSHOT_DIR;
  if (!dir) return;
  mkdirSync(dir,{recursive:true});
  // Hover a neutral part of the toast, not the button, to pause the normal
  // presentation timer through both theme captures on slow Windows runners.
  await toast.hover({position:{x:13,y:17}});
  const box=await toast.boundingBox();
  if (!box) throw new Error('Toast disappeared before its visual evidence');
  const view=page.viewportSize();
  const left=Math.max(0,Math.floor(box.x-12)), top=Math.max(0,Math.floor(box.y-10));
  await page.screenshot({path:join(dir,filename),clip:{
    x:left,y:top,width:Math.min(view.width-left,Math.ceil(box.width+24)),
    height:Math.min(view.height-top,Math.ceil(box.height+20)),
  }, animations:'disabled'});
}

test('单条和两条删除提示带字幕单位，两条可撤销', async ({page}) => {
  await page.locator('.cue[data-idx="2"] .text').first().click({button:'right'});
  await menu(page).getByText('删除字幕', {exact:true}).click();
  await expect(notice(page,'已删除 1 条字幕')).toHaveText('已删除 1 条字幕');
  await page.keyboard.press('Control+z');
  await expect.poll(() => amounts(page)).toMatchObject({main:3});
  await selectMain(page,[1,2]);
  await page.locator('.cue[data-idx="1"] .text').first().click({button:'right'});
  await menu(page).getByText('删除 2 条字幕', {exact:true}).click();
  const toast = notice(page,'已删除 2 条字幕');
  await expect(toast.locator('.hint-message')).toHaveText('已删除 2 条字幕');
  await exactUndo(toast).click();
  await expect.poll(() => amounts(page)).toMatchObject({main:3});
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
  await selectMain(page,[2]);
  await page.locator('.cue[data-idx="2"] .text').first().click({button:'right'});
  await menu(page).getByText('Delete subtitle', {exact:true}).click();
  await expect(notice(page,'Deleted 1 subtitle')).toHaveText('Deleted 1 subtitle');
});

test('批量删除：聚合实际删除数，Undo 一次恢复副轨、绑定、字词和选区', async ({page}) => {
  const before=await projectTruth(page);
  await bulkDelete(page);
  const baseline = process.env.MAW_TOAST_BASELINE === '1';
  const toast=notice(page,baseline?'已删除 2 条字幕':'已删除 3 条字幕');
  await expect(toast).toBeVisible();
  if (!baseline) await expect(toast.locator('.hint-message')).toHaveText('已删除 3 条字幕');
  await captureToast(page,toast,baseline?'toast-before.png':'toast-after-dark.png');
  if (baseline) { await expect(exactUndo(toast)).toHaveCount(0); return; }
  await expect.poll(() => amounts(page)).toEqual({ main:1, secondary:2, bindings:0 });
  const button=exactUndo(toast);
  await expect(button).toHaveText('撤销');
  await expect(toast.locator('.hint-close')).toHaveText('×');
  const style=await toast.evaluate(card=>{
    const [message,undo,close]=[...card.children].map(el=>el.getBoundingClientRect());
    return { messageToUndo:undo.left-message.right, undoToClose:close.left-undo.right,
      css:getComputedStyle(card.querySelector('.hint-undo')).backgroundColor, text:card.textContent };
  });
  expect(style.messageToUndo).toBeGreaterThanOrEqual(7);
  expect(style.undoToClose).toBeGreaterThanOrEqual(7);
  expect(style.text).not.toContain('·');
  expect(style.css).toBe('rgb(237, 240, 243)');
  await page.evaluate(() => MaweTheme.applyTheme('light', {rerenderWaveform:false}));
  await captureToast(page,toast,'toast-after-light.png');
  await expect(button).toHaveCSS('background-color','rgb(237, 240, 243)');
  const old=await button.elementHandle();
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(()=>projectTruth(page)).toBe(before);
  await expect.poll(()=>amounts(page)).toEqual({main:3,secondary:3,bindings:1});
  // Even a retained DOM reference or a replay cannot consume another entry.
  await old.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(()=>amounts(page)).toEqual({main:1,secondary:2,bindings:0});
  await old.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await expect.poll(()=>amounts(page)).toEqual({main:1,secondary:2,bindings:0});
  await page.keyboard.press('Control+z');
  await expect.poll(()=>projectTruth(page)).toBe(before);
});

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
  await expect.poll(()=>page.evaluate(()=>MaweBoot.DATA.segments.slice(0,2).map(cue=>cue.start))).toEqual([675,2175]);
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
  await expect.poll(()=>page.evaluate(()=>MaweBoot.DATA.segments.map(cue=>cue.text)))
    .toEqual(['雨掠过堤岸','雨穿过旧街','后来手工写的新字幕']);
  await page.keyboard.press('Control+z');
  await expect.poll(()=>page.evaluate(()=>MaweBoot.DATA.segments.map(cue=>cue.text)))
    .toEqual(['雨掠过堤岸','雨穿过旧街',three]);
});

test('清除叠加轨表情包与清色：保存组关系，Undo 和普通 Ctrl+Z 各复原原数据', async ({page}) => {
  const before=await projectTruth(page);
  await page.locator('.cue[data-overlay-idx="0"]').click({button:'right'});
  await menu(page).getByText('移除表情包',{exact:true}).click();
  const stickerToast=notice(page,'已清除叠加字幕表情包');
  await expect(exactUndo(stickerToast)).toBeEnabled();
  await stickerToast.hover({position:{x:13,y:17}});
  await expect.poll(()=>page.evaluate(()=>[Boolean(MaweBoot.DATA.overlay_track.segments[0].sticker),
    Boolean(MaweBoot.DATA.overlay_track.segments[1].sticker)])).toEqual([false,true]);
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
    MaweBoot.DATA.segments[0].start-600, MaweBoot.DATA.segments[1].start-2100,
    MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].start-600,
  ]);
  expect(shifts[0]).toBeGreaterThan(0);
  expect(shifts[0]).toBe(shifts[1]);
  expect(shifts[0]).toBe(shifts[2]);
  await undo.click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
});

test('独立副轨与叠加轨批量 Delete 各自不改其它轨道，Undo 后全文一致', async ({page}) => {
  const before=await projectTruth(page);
  await page.evaluate(() => {
    MaweSelection.selectOnlyExtension(1);
    MaweSelection.addManyToExtensionSelection([2]);
  });
  await page.keyboard.press('Delete');
  const secondary=exactUndo(notice(page,'已删除 2 条副字幕'));
  await expect(secondary).toBeEnabled();
  await expect.poll(()=>amounts(page)).toEqual({main:3,secondary:1,bindings:1});
  await secondary.click();
  await expect.poll(()=>projectTruth(page)).toBe(before);

  await page.locator('.cue[data-overlay-idx="0"]').getByText('试片标记',{exact:true}).click();
  await page.locator('.cue[data-overlay-idx="1"]').getByText('下一处画面',{exact:true}).click({modifiers:['Control']});
  await page.keyboard.press('Delete');
  const overlay=exactUndo(notice(page,'已删除 2 条叠加字幕'));
  await expect(overlay).toBeEnabled();
  await expect.poll(()=>page.evaluate(()=>MaweBoot.DATA.overlay_track.segments.length)).toBe(0);
  await expect.poll(()=>amounts(page)).toEqual({main:3,secondary:3,bindings:1});
  await overlay.click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
});

test('服务器已写入旧版本、响应尚未到：Undo 前后都留脏，下次保存重开恢复正确版本', async ({page}) => {
  test.setTimeout(120_000);
  const before=await projectTruth(page);
  await bulkDelete(page);
  const undo=exactUndo(notice(page,'已删除 3 条字幕'));
  await undo.focus();
  let letReply, recordDiskWrite;
  const held=new Promise(resolve=>{letReply=resolve;});
  const written=new Promise(resolve=>{recordDiskWrite=resolve;});
  const holdFirstSave=async route => {
    if(route.request().method()!=='POST') return route.fallback();
    try {
      const response=await route.fetch();
      recordDiskWrite(response.status());
      await held;
      await route.fulfill({response});
    } catch (error) {
      recordDiskWrite(String(error));
      await route.abort().catch(()=>{});
    }
  };
  await page.route('**/api/project',holdFirstSave);
  try {
    await page.keyboard.press('Control+s');
    expect(await written).toBe(200);
    expect(JSON.parse(readFileSync(projectPath,'utf8')).segments).toHaveLength(1);
    await undo.click();
    await expect.poll(()=>projectTruth(page)).toBe(before);
    await expect(page.locator('#json-name')).toHaveClass(/dirty/);
  } finally {
    letReply();
  }
  await expect.poll(()=>page.evaluate(()=>MaweServerSave.projectSaveInFlight)).toBe(false);
  await expect(page.locator('#json-name')).toHaveClass(/dirty/);
  await page.unroute('**/api/project',holdFirstSave);
  const res=page.waitForResponse(res=>res.url().endsWith('/api/project')&&res.request().method()==='POST');
  await page.keyboard.press('Control+s');
  expect((await res).status()).toBe(200);
  await expect(page.locator('#json-name')).not.toHaveClass(/dirty/);
  expect(JSON.parse(readFileSync(projectPath,'utf8')).segments.map(cue=>cue.text)).toEqual([one,two,three]);
  await reopenSavedProject(page);
});

test('保存失败仍可撤销当前内存操作，切换项目不会撤掉另一项目的记录', async ({page}) => {
  test.setTimeout(120_000);
  const before=await projectTruth(page);
  await bulkDelete(page);
  const undo=exactUndo(notice(page,'已删除 3 条字幕'));
  await undo.focus();
  const save=page.waitForResponse(res=>res.url().endsWith('/api/project') && res.request().method()==='POST' && res.status()===503);
  await page.route('**/api/project',route=>route.request().method()==='POST'
    ?route.fulfill({status:503,json:{error:'Synthetic persistence failure'}}):route.fallback());
  await page.keyboard.press('Control+s');
  await save;
  await expect.poll(()=>page.evaluate(()=>MaweServerSave.projectSaveInFlight)).toBe(false);
  await page.locator('#hint-stack .hint-transient').hover();
  await undo.click();
  await expect.poll(()=>projectTruth(page)).toBe(before);
  await page.unroute('**/api/project');
  expect(JSON.parse(readFileSync(projectPath,'utf8')).segments.map(cue=>cue.text)).toEqual([one,two,three]);
  await reopenSavedProject(page);

  await bulkDelete(page);
  const stale=await exactUndo(notice(page,'已删除 3 条字幕')).elementHandle();
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#open-project-file').setInputFiles({
    name:'synthetic-next.mosp', mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({media:'',segments:[
      {id:'next-cue',start:700,end:2000,text:'另一个测试工程'},
      {id:'next-keep',start:2400,end:3300,text:'保持不变'},
    ]}),'utf8'),
  });
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toHaveText('另一个测试工程');
  await selectMain(page,[1]);
  await page.keyboard.press('Delete');
  // Leave a real and different history entry in the new project. An old
  // button reaching generic Undo would now bring the deleted row back.
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(0);
  await expect(page.locator('#undo-btn')).toBeEnabled();
  await stale.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toHaveText('另一个测试工程');
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cue[data-idx="1"] .text').first()).toHaveText('保持不变');
});
