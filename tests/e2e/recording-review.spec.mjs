import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';

test.beforeEach(async ({page}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('maw.new-features.editor.session.v1', 'done');
    sessionStorage.setItem('maw.new-features.launcher.session.v1', 'done');
  });
});
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanupTempDir, disableOnboarding, dismissStartupForSession, findFreePort, generateWav, makeTempDir,
  startAlignmentServer, startServer } from './helpers.mjs';

test('existing take review exposes independent ASR confirmation and blocks unconfirmed wording',async({page})=>{
  const dir=makeTempDir('recording-review');let server;
  try {
    const media=generateWav(join(dir,'audio.wav'),7);
    const source=join(dir,'raw.mosp'),script=join(dir,'script.txt');
    writeFileSync(source,JSON.stringify({model:'qwen3-asr',language:'zh',media,segments:[
      {id:'s1',text:'你好世界',start:500,end:2000},
      {id:'s2',text:'今天介绍两种方法',start:3000,end:4000},
      {id:'s3',text:'额外补充说明',start:4500,end:5500},
    ]}));
    writeFileSync(script,'你好，世界。\n今天介绍三种方法。');
    server=await startAlignmentServer(source,script,await findFreePort());
    await page.goto(server.url);
    await page.locator('#recording-enable').check();
    await expect(page.locator('#recording-status')).toContainText('原始 ASR');
    await page.locator('#recording-source').check();
    await expect(page.locator('#recording-status')).toContainText('有差异');
    await expect(page.locator('#recording-generate')).toBeDisabled();
    await page.locator('#recording-lines input[data-line-id="line-002"]').check();
    await expect(page.locator('#recording-generate')).toBeEnabled();
    const gap=await page.locator('.recording-actions').evaluate(node=>node.getBoundingClientRect().top-node.previousElementSibling.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(8);
    writeFileSync(test.info().outputPath("spacing.json"),JSON.stringify({minimum:8,measuredVerticalGap:gap},null,2));
    await page.locator('#recording-panel').screenshot({path:test.info().outputPath('recording-review.png')});
    await page.locator('#skip-gap-playback').uncheck();
    const gapRange=page.locator('#gap-overlay .gap-range:not(.gap-range-preview)').first();
    await expect(gapRange).toBeVisible();
    await gapRange.click({modifiers:['Alt']});
    await expect(gapRange).toHaveClass(/restored/);
    await expect.poll(()=>page.evaluate(()=>window.MAWRecordingReview.snapshot().gapRemove?.gaps.some(g=>g.removed===false))).toBe(true);
    await expect.poll(()=>page.evaluate(()=>{
      const signature=window.MAWRecordingReview.snapshot().inputSignature;
      return JSON.parse(localStorage.getItem('maw.recording.review.v1.'+signature))?.gapRemove?.gaps.some(g=>g.removed===false);
    })).toBe(true);
    await page.reload();
    await expect(page.locator('#recording-enable')).toBeChecked();
    await expect(page.locator('#recording-lines input[data-line-id="line-002"]')).toBeChecked();
    await expect(page.locator('#recording-generate')).toBeEnabled();
    await expect(page.locator('#skip-gap-playback')).not.toBeChecked();
    await expect(page.locator('#gap-overlay .gap-range.restored')).toHaveCount(1);
    expect(await page.evaluate(()=>{
      const signature=window.MAWRecordingReview.snapshot().inputSignature;
      return JSON.parse(localStorage.getItem('maw.recording.review.v1.'+signature)).requestToken;
    })).toBeUndefined();
    const state=await(await page.request.get(server.url+'api/state')).json();
    const noToken=await page.request.post(server.url+'api/recording/start',{data:{inputSignature:state.recordingInputSignature}});
    expect(noToken.status()).toBe(403);
  } finally {await server?.stop();cleanupTempDir(dir);}
});

test('generated script project retains extra content, gap decisions and original timings through MAWE save',async({page})=>{
  const dir=makeTempDir('recording-final-roundtrip');let server;
  try {
    const media=generateWav(join(dir,'audio.wav'),5),source=join(dir,'raw.mosp'),script=join(dir,'script.txt');
    writeFileSync(source,JSON.stringify({model:'qwen3-asr',language:'zh',media,segments:[
      {id:'source-1',text:'你好世界',start:500,end:2000},
      {id:'source-2',text:'额外说明',start:3000,end:4000},
    ]}));
    writeFileSync(script,'你好，世界。');
    const code=`
import json,sys
from pathlib import Path
from unittest import mock
from maw.script_alignment import align_project_to_script
from maw.script_recording_workflow import input_signature,run_recording_job,load_recording_inputs
from maw.timestamp_alignment import TimedToken
source,script=Path(sys.argv[1]),Path(sys.argv[2])
project,text,media=load_recording_inputs(source,script)
alignment=align_project_to_script(project,text)
request={"selectedByLine":alignment["defaultSelection"],"sourceConfirmed":True,"inputSignature":input_signature(source,script,media)}
class Backend:
    def align(self,audio,text,*,language=None):
        return [TimedToken("你",100,300),TimedToken("好",300,500),TimedToken("世",600,800),TimedToken("界",800,1100)]
with mock.patch("maw.local_asr.create_local_engine",side_effect=AssertionError("ASR must not rerun")):
    print(json.dumps(run_recording_job(source,script,request,backend=Backend())))
`;
    const python=process.env.MAW_E2E_PYTHON;
    const result=JSON.parse(execFileSync(python,['-c',code,source,script],{encoding:'utf8'}).trim().split('\n').at(-1));
    const before=JSON.parse(readFileSync(result.projectPath,'utf8'));
    server=await startServer(result.projectPath,media,await findFreePort());
    await disableOnboarding(page);await page.goto(server.url);
    await page.waitForFunction(()=>window.MAWE_EDITOR_BRIDGE?.data?.segments.length===2);
    const take=()=>page.evaluate(()=>({
      segments:MaweBoot.DATA.segments.map(({id,text,start,end,items})=>({id,text,start,end,items:items||[]})),
      gap:MaweBoot.DATA.gap_remove,recording:MaweBoot.DATA.script_alignment.recording,
    }));
    const initial=await take();
    expect(initial.segments.map(c=>c.text)).toEqual(['你好，世界。','额外说明']);
    expect(initial.segments[0].items.map(c=>[c.start,c.end])).toEqual([[600,800],[800,1000],[1100,1300],[1300,1600]]);
    const saved=page.waitForResponse(r=>r.url().endsWith('/api/project')&&r.request().method()==='POST');
    await page.locator('#save-project').click();expect((await saved).ok()).toBe(true);
    await page.reload();await page.waitForFunction(()=>window.MAWE_EDITOR_BRIDGE?.data?.segments.length===2);
    expect(await take()).toEqual(initial);
    expect(JSON.parse(readFileSync(source,'utf8')).segments[0].text).toBe('你好世界');
    expect(before.gap_remove.gaps).toEqual(initial.gap.gaps);
    await page.screenshot({path:test.info().outputPath('recording-mawe-roundtrip.png')});
  } finally {await server?.stop();cleanupTempDir(dir);}
});

async function openRecordingLauncher(page) {
  await dismissStartupForSession(page, 'launcher');
  await page.goto(pathToFileURL(resolve('web/launcher/index.html')).href);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
}

test('Launcher recording input labels follow the UI language without resetting the mode', async ({ page }) => {
  await openRecordingLauncher(page);
  await page.locator('#toolboxFab').click();
  await page.locator('#toolboxUtilitiesPrimaryTab').click();
  await page.locator('#toolboxAlignmentTab').click();
  const mode = page.locator('#toolboxRecordingInputMode');
  const label = page.locator('label[for="toolboxRecordingInputMode"]');
  await expect(label).toHaveText('输入方式');
  await expect(mode.locator('option')).toHaveText(['使用已有原始 ASR 工程', '从录音开始']);
  await mode.selectOption('recording');
  await page.evaluate(() => document.getElementById('langEn').click());
  await expect(label).toHaveText('Input mode');
  await expect(mode.locator('option')).toHaveText(['Use an existing raw ASR project', 'Start from a recording']);
  await expect(mode).toHaveValue('recording');
  await expect(page.locator('#runToolboxAlignment')).toHaveText('Transcribe and open speech alignment');
  await expect(page.locator('#cancelRecordingPreparation')).toHaveText('Stop transcription');
  await page.evaluate(() => document.getElementById('langZh').click());
  await expect(mode.locator('option:checked')).toHaveText('从录音开始');
  await expect(mode).toHaveValue('recording');
});

for (const scenario of ['same inputs', 'new files', 'new service', 'model changed during polling']) {
test(`Launcher recording mode: ${scenario}`,async({page})=>{
  const changeInputs=scenario==='new files';
  await openRecordingLauncher(page);
  await expect(page.locator('#mediaPath')).toHaveValue('');
  await page.locator('#toolboxFab').click();await page.locator('#toolboxUtilitiesPrimaryTab').click();await page.locator('#toolboxAlignmentTab').click();
  const run=page.locator('#runToolboxAlignment');
  const silence=page.locator('#toolboxAlignmentAutoSilence');
  const parameters=page.locator('#toolboxAlignmentGapParameters');
  await expect(run).toHaveText('打开口播对齐');
  await page.locator('#toolboxRecordingInputMode').selectOption('recording');
  await expect(run).toHaveText('转写并打开口播对齐');
  await expect(silence).not.toBeChecked();
  await expect(parameters).toBeHidden();
  await silence.check();
  await expect(parameters).toBeVisible();
  const silenceGap=await parameters.evaluate(node=>node.getBoundingClientRect().top-node.previousElementSibling.getBoundingClientRect().bottom);
  expect(silenceGap).toBeGreaterThanOrEqual(8);
  if (scenario!=='same inputs') {
    await silence.uncheck();
    await expect(parameters).toBeHidden();
  }
  await expect(page.locator('#toolboxAlignmentProjectDropZone')).toBeHidden();
  await page.locator('#toolboxAlignmentScriptPath').fill('/tmp/script.txt');
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/audio.wav');
  await page.evaluate((scenario)=>{
    const original=window.MAWLauncher.callBackend;
    const getPayload=window.MAWLauncher.getRecordingReviewTranscriptionPayload;
    window.MAWLauncher.getRecordingReviewTranscriptionPayload=media=>({
      ...getPayload(media),
      ...(window.recordingEndpoint ? {openaiBaseUrl:window.recordingEndpoint} : {}),
      ...(window.recordingModel ? {modelId:window.recordingModel} : {}),
    });
    let polls=0;
    window.recordingStarts=0;
    window.MAWLauncher.callBackend=async(method,payload)=>{
      if(method==='start_recording_review'){window.recordingStarts++;window.recordingPayload=payload;return {ok:true,status:'running'};}
      if(method==='recording_review_status'){
        if(++polls<=3)return {ok:false,error:'Temporary status error'};
        if (scenario==='new files' && polls===4) return {ok:true,status:'running'};
        if (scenario==='model changed during polling' && polls===4) window.recordingModel='changed-model';
        const isNew=window.recordingStarts===2;
        return {ok:true,status:'ready',projectPath:isNew?'/tmp/new.mosp':'/tmp/raw.mosp',scriptPath:window.recordingPayload.scriptPath,mediaPath:window.recordingPayload.transcription.mediaPath};
      }
      if(method==='start_alignment_server'){window.recordingServerPayload=payload;return {ok:true,url:'http://127.0.0.1:8260/'};}
      if(method==='open_url')return {ok:true};
      return original(method,payload);
    };
  }, scenario);
  await page.locator('#runToolboxAlignment').click();
  await expect(page.locator('#toolboxResultText')).toHaveText('Temporary status error');
  await expect(page.locator('#cancelRecordingPreparation')).toBeVisible();
  await expect(page.locator('#toolboxResultText')).toContainText('再次点击可重新查询');
  if (changeInputs) {
    await page.locator('#toolboxAlignmentScriptPath').fill('/tmp/new.txt');
    await page.locator('#toolboxUtilityMediaPath').fill('/tmp/new.wav');
    await page.locator('#runToolboxAlignment').click();
    await expect(page.locator('#toolboxResultText')).toContainText('输入已更改');
    await expect(page.locator('#cancelRecordingPreparation')).toBeVisible();
    expect(await page.evaluate(()=>window.recordingServerPayload)).toBeUndefined();
  }
  if (scenario==='new service') await page.evaluate(()=>{window.recordingEndpoint='https://example.test/v1';});
  await page.locator('#runToolboxAlignment').click();
  if (scenario==='model changed during polling') {
    await expect(page.locator('#toolboxResultText')).toContainText('未打开上一次结果');
    expect(await page.evaluate(()=>window.recordingServerPayload)).toBeUndefined();
    await page.locator('#runToolboxAlignment').click();
  }
  const newTask=scenario!=='same inputs';
  const expectedProject=newTask?'/tmp/new.mosp':'/tmp/raw.mosp';
  const expectedScript=changeInputs?'/tmp/new.txt':'/tmp/script.txt';
  const expectedMedia=changeInputs?'/tmp/new.wav':'/tmp/audio.wav';
  await expect(page.locator('#toolboxAlignmentProjectPath')).toHaveValue(expectedProject);
  await expect(page.locator('#cancelRecordingPreparation')).toBeHidden();
  expect(await page.evaluate(()=>window.recordingPayload.scriptPath)).toBe(expectedScript);
  expect(await page.evaluate(()=>window.recordingStarts)).toBe(newTask?2:1);
  expect(await page.evaluate(()=>window.recordingPayload.transcription.providerId)).toBeTruthy();
  expect(await page.evaluate(()=>window.recordingPayload.transcription)).toMatchObject({mediaPath:expectedMedia,srtPath:''});
  expect(await page.evaluate(()=>window.recordingServerPayload)).toMatchObject({projectPath:expectedProject,scriptPath:expectedScript,mediaPath:expectedMedia});
  expect(await page.evaluate(()=>window.recordingServerPayload)).toMatchObject({
    autoMarkSilence:scenario==='same inputs', gapRemove:scenario==='same inputs'?{minimum_ms:400}:null,
  });
  const gap=await page.locator('#toolboxAlignmentInputs').evaluate(node=>node.getBoundingClientRect().top-node.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  writeFileSync(test.info().outputPath("spacing.json"),JSON.stringify({minimum:8,measuredVerticalGap:gap},null,2));
  await page.locator('#toolboxAlignmentPanel').screenshot({path:test.info().outputPath('recording-launcher.png')});
});
}

test('review can retry after failure and resume cancellation or source fill after reload',async({page})=>{
  const dir=makeTempDir('recording-lifecycle');let server;
  try {
    const media=generateWav(join(dir,'audio.wav'),3),source=join(dir,'raw.mosp'),script=join(dir,'script.txt');
    writeFileSync(source,JSON.stringify({model:'qwen3-asr',language:'zh',media,
      segments:[{id:'s1',text:'你好世界',start:500,end:2000}]}));
    writeFileSync(script,'你好，世界。');
    server=await startAlignmentServer(source,script,await findFreePort());
    let status='idle',operation='start',starts=0;
    const body=()=>({ok:true,status,operation,message:status==='error'?'模拟模型失败':status,
      ...(status==='complete'?{artifact:{projectPath:'filled.mosp'}}:{})});
    await page.route('**/api/recording/status',route=>route.fulfill({json:body()}));
    await page.route('**/api/recording/start',route=>{starts++;status='error';return route.fulfill({json:{ok:true,status:'running',operation}});});
    await page.route('**/api/recording/cancel',route=>{status='cancelled';return route.fulfill({json:body()});});
    await page.route('**/api/recording/fill',route=>{operation='fill';status='complete';return route.fulfill({json:body()});});
    await page.goto(server.url);await page.locator('#recording-enable').check();await page.locator('#recording-source').check();
    await expect(page.locator('#recording-generate')).toBeEnabled();
    await page.locator('#recording-generate').click();
    await expect(page.locator('#recording-status')).toContainText('模拟模型失败');
    await expect(page.locator('#recording-generate')).toBeEnabled();
    await page.locator('#recording-generate').click();
    await expect.poll(()=>starts).toBe(2);
    await expect(page.locator('#recording-generate')).toBeEnabled();
    status='running';await page.reload();
    await expect(page.locator('#recording-cancel')).toBeEnabled();
    await expect(page.locator('#recording-generate')).toBeDisabled();
    await page.locator('#recording-cancel').click();
    await expect(page.locator('#recording-status')).toContainText('cancelled');
    await expect(page.locator('#recording-generate')).toBeEnabled();
    await page.locator('#recording-fill').click();
    await expect(page.locator('#recording-status')).toContainText('已补码');
    await expect(page.locator('#recording-status')).toContainText('filled.mosp');
    await page.locator('#recording-panel').screenshot({path:test.info().outputPath('recording-lifecycle.png')});
  } finally {await server?.stop();cleanupTempDir(dir);}
});
