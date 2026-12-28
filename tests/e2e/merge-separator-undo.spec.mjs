import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, importProject, disableOnboarding, findFreePort, generateWaveformPayload, generateWav, makeTempDir, startServer } from './helpers.mjs';

const leading = 'City lights ';
const following = ' after rain';
const mergedWithout = leading + following;
const cue = (id, start, end, text, extras = {}) => ({ id, start, end, text, ...extras });
const main = [
  cue('city-first', 600, 1300, leading, {
    color:{name:'red',value:'#cc5060',start:600,end:2800},
    items:[{start:600,end:1300,text:leading}],
  }),
  cue('city-second', 2100, 2800, following, {
    color_ref:{name:'red',headIdx:0},
    items:[{start:2100,end:2800,text:following}],
  }),
  cue('city-third', 4700, 5400, 'Later tonight'),
];
const translation = [
  cue('translation-first', 600, 1300, 'Harbor notes'),
  cue('translation-second', 2100, 2800, 'next scene'),
];
const overlays = [
  cue('overlay-first', 1400, 1750, 'Wide angle'),
  cue('overlay-second', 3200, 3650, 'late evening'),
];
let server, media, projectFile, root;

test.beforeEach(async ({page}) => {
  root = makeTempDir('merge-separator');
  media = generateWav(join(root, 'synthetic-merge.wav'), 12);
  projectFile = join(root, 'synthetic-merge.mosp');
  writeFileSync(projectFile, JSON.stringify(importProject({
    media, segments:main, waveform:generateWaveformPayload(12000),
    multi_subtitle:{
      schema:'moy.asr.multi_subtitle.v1',enabled:true,display_mode:'both',active_track_id:'sample-translation',
      tracks:[{id:'sample-translation',name:'Translation',language:'English',segments:translation}],
      bindings:[0,1].map(i => ({
        id:'pair-' + i,track_id:'sample-translation',main_segment_ids:[main[i].id],extension_segment_ids:[translation[i].id],
      })),
    },
    overlay_track:{enabled:true,segments:overlays},
  }).project),'utf8');
  server = await startServer(projectFile, media, await findFreePort());
  await disableOnboarding(page,{skipNewFeatures:true});
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
    autoSaveProject:false,projectBackupEnabled:false,showQuickEditAfterMerge:true,mergeForgeEffect:false,theme:'dark',
  })));
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toContainText('City lights');
});

test.afterEach(async () => { await server?.stop(); server=undefined; cleanupTempDir(root); });

const toast = (page,text) => page.locator('.hint-card').filter({hasText:text}).last();
const action = (page,text) => toast(page,text).locator('.hint-undo');
const draft = page => page.locator('.waveform-cue-quick-edit-text');
const data = page => page.evaluate(() => JSON.parse(MaweState.segmentsFingerprint()));
const justMain = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(cue=>cue.text));
const primaryTrack = snapshot => snapshot.tracks.find(track => track.role === 'main');
const primary = snapshot => primaryTrack(snapshot).segments[0];
const overlayTrack = snapshot => snapshot.tracks.find(track => track.role === 'overlay');
const companion = snapshot => snapshot.tracks.find(track => track.role === 'secondary').segments;
const fixedFields = ({ text, items, ...fields }) => fields;
const withoutBlank = fields => fields.map(({ start, end, text }) => ({start,end,text}));

async function choose(page,track,indices) {
  if (track === 'overlay') {
    for (const [i, index] of indices.entries()) {
      await page.locator('.overlay-track-cue[data-overlay-idx="' + index + '"] .text').click(
        i === 0 ? {} : { modifiers: ['ControlOrMeta'] });
    }
    return;
  }
  await page.evaluate(({track,indices})=>{
    const first=indices[0], remaining=indices.slice(1);
    if (track==='main') {
      MaweSelection.selectOnly(first);
      MaweSelection.addManyToSelection(remaining);
    } else if(track==='extension') {
      MaweSelection.selectOnlyExtension(first);
      MaweSelection.addManyToExtensionSelection(remaining);

    }
  },{track,indices});
}

async function mergeMain(page, indices=[0,1]) {
  await choose(page,'main',indices);
  await page.locator(`.cue[data-idx="${indices[0]}"] .text`).first().click({button:'right'});
  await page.locator('#ctxmenu').getByText(`合并 ${indices.length} 条字幕`,{exact:true}).click();
}

test('合并两条：只去自动的一个空格，保留原文空白、精确样式时轴、联动副轨与完整历史', async ({page}) => {
  const original=await data(page);
  await mergeMain(page);
  const undo=action(page,'已添加中间空格');
  await expect(undo).toHaveText('撤销');
  const merged=await data(page);
  expect(primary(merged).text).toBe(leading+' '+following);
  expect(companion(merged)).toHaveLength(1);
  expect(companion(merged)[0].text).toBe('Harbor notes next scene');
  const selection=await page.evaluate(()=>MaweHistory.snapshotEditorSelection());
  await expect(toast(page,'已添加中间空格').locator('.hint-close')).toHaveText('×');
  expect(await toast(page,'已添加中间空格').textContent()).not.toContain('·');
  const old=await undo.elementHandle();
  // The click must work with the default post-merge editor open.
  await expect(draft(page)).toBeVisible();
  await undo.click();
  await expect(draft(page)).toBeHidden();
  const corrected=await data(page);
  expect(primary(corrected).text).toBe(mergedWithout);
  expect(fixedFields(primary(corrected))).toEqual(fixedFields(primary(merged)));
  expect(withoutBlank(primary(corrected).items)).toEqual(withoutBlank(primaryTrack(original).segments.slice(0,2).flatMap(cue=>cue.items)));
  expect(companion(corrected)).toEqual(companion(merged));
  expect(corrected.bindings).toEqual(merged.bindings);
  expect(await page.evaluate(()=>MaweHistory.snapshotEditorSelection())).toEqual(selection);
  await old.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  expect(await data(page)).toEqual(corrected);

  await page.keyboard.press('Control+z');
  await expect.poll(()=>data(page)).toEqual(merged);
  await page.keyboard.press('Control+z');
  await expect.poll(()=>data(page)).toEqual(original);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(()=>data(page)).toEqual(merged);
  await old.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  expect(await data(page)).toEqual(merged); // Redo did not revive the old action.
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(()=>data(page)).toEqual(corrected);
});

test('直接合并副轨和叠加轨时，撤销只清除当前轨的自动字符', async ({page}) => {
  const original=await data(page);
  await choose(page,'extension',[0,1]);
  await page.keyboard.press('c');
  let undo=action(page,'已添加中间空格');
  await expect(undo).toHaveText('撤销');
  await expect(page.locator('.hint-card:not([inert])').filter({ hasText: '原绑定已解除' })).toBeVisible();
  const merged=await data(page);
  expect(companion(merged)[0].text).toBe('Harbor notes next scene');
  await undo.click();
  let corrected=await data(page);
  expect(companion(corrected)[0].text).toBe('Harbor notesnext scene');
  expect(fixedFields(companion(corrected)[0])).toEqual(fixedFields(companion(merged)[0]));
  expect(primaryTrack(corrected).segments).toEqual(primaryTrack(original).segments);
  expect(overlayTrack(corrected)).toEqual(overlayTrack(original));

  await choose(page,'overlay',[0,1]);
  const selection = await page.evaluate(() => MaweHistory.snapshotEditorSelection());
  await page.keyboard.press('c');
  undo=action(page,'已添加中间空格');
  await expect(undo).toHaveText('撤销');
  const mergedOverlay=overlayTrack(await data(page)).segments[0];
  await undo.click();
  const overlay=overlayTrack(await data(page)).segments[0];
  expect(overlay.text).toBe('Wide anglelate evening');
  expect(fixedFields(overlay)).toEqual(fixedFields(mergedOverlay));
  expect(companion(await data(page))).toEqual(companion(corrected));
  expect(primaryTrack(await data(page)).segments).toEqual(primaryTrack(original).segments);
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await data(page)).toEqual(corrected);
  expect(await page.evaluate(() => MaweHistory.snapshotEditorSelection())).toEqual(selection);
});

test('拆分预览开启时不允许提示撤销改变预览中的字幕', async ({page}) => {
  await mergeMain(page);
  const undo = action(page,'已添加中间空格');
  await expect(undo).toBeVisible();
  await page.locator('.cue[data-idx="0"] .text').first().click();
  await page.keyboard.press('b');
  const modal = page.locator('#multi-subtitle-split-modal');
  await expect(modal).toHaveClass(/show/);
  const before = await data(page);
  await undo.click();
  await expect(modal).toHaveClass(/show/);
  expect(await data(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  expect((await justMain(page))[0]).toBe('City lights ');
});

test('不插字符或合并三条时只显示合并结果，不显示分隔操作', async ({page}) => {
  await page.evaluate(()=>MaweSettings.updateEditorSettings({mergeJoinTextWord:'',mergeJoinTextContinuous:''}));
  await mergeMain(page);
  await expect(toast(page,'已合并两条字幕')).toBeVisible();
  await expect(page.locator('.hint-undo')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(()=>justMain(page)).toEqual(main.map(cue=>cue.text));

  await page.evaluate(()=>MaweSettings.updateEditorSettings({mergeJoinTextWord:' / ',mergeJoinTextContinuous:' / '}));
  await mergeMain(page,[0,1,2]);
  await expect(toast(page,'已合并 3 条')).toBeVisible();
  await expect(page.locator('.hint-undo')).toHaveCount(0);
  expect((await justMain(page))[0]).toBe(leading+' / '+following+' / '+main[2].text);
});

test('自定义中间字符的英文按钮可键盘操作；原有空白不删，并提供真实界面对照', async ({page}) => {
  await page.evaluate(()=>MaweSettings.updateEditorSettings({mergeJoinTextWord:' / ',mergeJoinTextContinuous:' / '}));
  await mergeMain(page);
  const hint=toast(page,'已添加中间字符');
  const undo=hint.locator('.hint-undo');
  await expect(undo).toHaveText('撤销');
  await hint.hover({position:{x:13,y:17}});
  const dir=process.env.MAW_MERGE_SCREENSHOT_DIR;
  if(dir) {
    mkdirSync(dir,{recursive:true});
    const note=await hint.boundingBox();
    const row=await page.locator('.cue[data-idx="0"]').first().boundingBox();
    const x=Math.max(0,Math.floor(Math.min(row.x,note.x)-10));
    const y=Math.max(0,Math.floor(Math.min(row.y,note.y)-8));
    const view=page.viewportSize();
    const right=Math.min(view.width,Math.ceil(Math.max(row.x+row.width,note.x+note.width)+10));
    const bottom=Math.min(view.height,Math.ceil(Math.max(row.y+row.height,note.y+note.height)+8));
    await page.screenshot({path:join(dir,'merge-separator-before-click.png'),clip:{x,y,width:right-x,height:bottom-y},animations:'disabled'});
    await undo.click();
    await expect.poll(()=>justMain(page)).toEqual([mergedWithout,main[2].text]);
    await page.screenshot({path:join(dir,'merge-separator-after-click.png'),clip:{x,y,width:right-x,height:bottom-y},animations:'disabled'});
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await mergeMain(page);
  }

  await page.keyboard.press('Escape'); // Leave the editor's own text input before keyboard navigation.
  await page.evaluate(()=>window.MAWE_I18N.applyLanguage('en'));
  const english=action(page,'Inserted a separator at the join');
  await expect(english).toHaveText('Undo');
  await english.focus();
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) MaweHint.flashHint('Status ' + i);
  });
  await expect(english).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(()=>justMain(page)).toEqual([mergedWithout,main[2].text]);
});

test('修改合并稿后旧提示不得改字，切换工程后也不能撤掉新工程的历史', async ({page}) => {
  await mergeMain(page);
  let undo=action(page,'已添加中间空格');
  await expect(undo).toBeVisible();
  const box=await undo.boundingBox();
  await draft(page).fill('An original revision from the user');
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await expect.poll(()=>justMain(page)).toEqual(['An original revision from the user',main[2].text]);

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await mergeMain(page);
  undo=action(page,'已添加中间空格');
  await expect(undo).toBeVisible();
  const old=await undo.elementHandle();
  await page.keyboard.press('Escape');
  page.on('dialog',dialog=>dialog.accept());
  await page.locator('#open-project-file').setInputFiles({
    name:'different-synthetic-project.mosp',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({media:'',segments:[
      cue('new-a',500,1300,'New timeline'),cue('new-b',1900,2700,'Keep me'),
    ]}),'utf8'),
  });
  await expect.poll(()=>justMain(page)).toEqual(['New timeline','Keep me']);
  await choose(page,'main',[1]);
  await page.keyboard.press('Delete');
  await expect.poll(()=>justMain(page)).toEqual(['New timeline']);
  await old.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  expect(await justMain(page)).toEqual(['New timeline']);
  await page.keyboard.press('Control+z');
  await expect.poll(()=>justMain(page)).toEqual(['New timeline','Keep me']);
});

test('真实 ASS 会误把接缝星号解释为加粗时，不提供删除分隔的按钮', async ({page}) => {
  await page.evaluate(()=>{
    MaweSettings.updateEditorSettings({assSpecialSymbolRule:'none',mergeJoinTextWord:' ',mergeJoinTextContinuous:' '});
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text='Intro*';
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items=null;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text='*worth**';
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].items=null;
    MaweCuePanel.renderAll();
  });
  await mergeMain(page);
  await expect(toast(page,'已合并两条字幕')).toBeVisible();
  await expect(page.locator('.hint-undo')).toHaveCount(0);
  expect((await justMain(page))[0]).toBe('Intro* *worth**');
  const styles=await page.evaluate(()=>{
    MaweSettings.updateEditorSettings({assSpecialSymbolRule:'double'});
    const withSpace=AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text;
    const bold=text=>window.AsrEditorUtils.assInlineStyleRuns(text,'double',{assSpecialSymbolRule:'double'})
      .some(run=>run.emphasized);
    return [bold(withSpace),bold(withSpace.replace(' ',''))];
  });
  expect(styles).toEqual([false,true]);
  await expect(page.locator('.hint-undo')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(()=>justMain(page)).toEqual(['Intro*','*worth**',main[2].text]);
});

test('保存请求未完成时，分隔撤销不得修改内存或覆盖磁盘', async ({page}) => {
  test.setTimeout(120_000);
  await mergeMain(page);
  await page.keyboard.press('Escape');
  const undo=action(page,'已添加中间空格');
  await undo.focus();
  let release, written;
  const held=new Promise(resolve=>{release=resolve;});
  const saving=new Promise(resolve=>{written=resolve;});
  const holdSave=async route=>{
    if (route.request().method()!=='POST') return route.fallback();
    try {
      const response=await route.fetch();
      written(response.status());
      await held;
      await route.fulfill({response});
    } catch(error){
      written(String(error));
      await route.abort().catch(()=>{});
    }
  };
  await page.route('**/api/project',holdSave);
  try {
    await page.keyboard.press('Control+s');
    expect(await saving).toBe(200);
    expect(primary(JSON.parse(readFileSync(projectFile,'utf8'))).text).toBe(leading+' '+following);
    await undo.click();
    expect(await justMain(page)).toEqual([leading+' '+following,main[2].text]);
  } finally {
    release();
  }
  await expect.poll(()=>page.evaluate(()=>MaweServerSave.projectSaveInFlight)).toBe(false);
  await expect(page.locator('#json-name')).not.toHaveClass(/dirty/);
  expect(primary(JSON.parse(readFileSync(projectFile,'utf8'))).text).toBe(leading+' '+following);
});
