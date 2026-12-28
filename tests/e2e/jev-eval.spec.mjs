import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {PYTHON_RUNNER} from './helpers.mjs';

let server, url;
test.beforeAll(async()=>{
  server = spawn(PYTHON_RUNNER.command,[...PYTHON_RUNNER.prefixArgs,'-B','tools/jev-eval/serve.py','--port','0','--no-browser'],{windowsHide:true});
  const [line] = await once(server.stdout,'data');
  url = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/jev-eval\/index.html/)[0];
});
test.afterAll(async()=>{
  if(server && server.exitCode===null){
    const done = once(server,'exit');
    server.kill(); await done;
  }
});

test('offline question bank, shared help, responsive layout and Playground signal',async({page},info)=>{
  await page.goto(pathToFileURL('tools/jev-eval/index.html').href);
  await expect(page.locator('#bailianKey')).toBeDisabled();
  await page.locator('#engine button[value=""]').click();
  await expect(page.locator('#key')).toBeDisabled();
  await expect(page.locator('#total')).toHaveText('118 题');
  await expect(page.locator('#groups button')).toHaveCount(12);
  await expect(page.locator('.row')).toHaveCount(30);
  await page.getByText('使用说明',{exact:true}).click();
  await expect(page.locator('.maw-doc-dialog')).toContainText('118 道');
  await page.keyboard.press('Escape');
  await page.locator('.sample').first().click();
  const download = page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 Signal'}).click();
  const signal=JSON.parse(readFileSync(await (await download).path(),'utf8'));
  expect(signal).toMatchObject({kind:'jev-signal',mode:'choice',state_format:'json'});
  expect(JSON.parse(signal.state)).toEqual({left:'New',right:'York'});
  expect(signal.criteria.map(c=>c.label)).toEqual(['space','join','unsure']);
  await page.keyboard.press('Escape');
  for(const [width,theme] of [[1340,'light'],[1080,'dark'],[805,'light'],[390,'dark'],[320,'light']]){
    await page.setViewportSize({width,height:850});
    if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('[data-tool-theme]').click();
    const sizes=await page.evaluate(()=>{
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      return {overflow:Math.max(...[...document.querySelectorAll('.layout,.workspace,.cols,.bar,#table,#groups button,.tools button')].map(el=>el.scrollWidth-el.clientWidth)),
        gap:rect('#key').left-rect('#model').right, height:rect('#run').height,
        min:Math.min(...[...document.body.querySelectorAll('*')].filter(el=>el.getClientRects().length).map(el=>parseFloat(getComputedStyle(el).fontSize)))};
    });
    expect(sizes.overflow).toBeLessThanOrEqual(1);
    if(width>620)expect(sizes.gap).toBeGreaterThanOrEqual(8);
    expect(sizes.height).toBeGreaterThanOrEqual(32);
    expect(sizes.min).toBeGreaterThanOrEqual(11);
    await page.screenshot({path:info.outputPath('bank-'+width+'.png')});
  }
  await page.locator('#groups button').last().click();
  await expect(page.locator('#title')).toHaveText('情绪标注');
  await expect(page.locator('.row')).toHaveCount(8);
  expect(await page.locator('#groups').evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
});

test('live UI with mock transport distinguishes errors, abstention, mistakes and coverage',async({page,request},info)=>{
  const api=new URL('/api/systemone',url).href;
  expect((await request.post(api,{data:{}})).status()).toBe(403);
  expect((await request.get(new URL('/serve.py',url).href)).status()).toBe(404);
  const calls=[];
  await page.route('**/api/systemone',async route=>{
    calls.push(route.request().postDataJSON());
    const n=calls.length;
    if(n===3)return route.fulfill({status:429,json:{}});
    await route.fulfill({json:{choice:['space','space','','unsure','join'][n-1],confidence:n===4?.65:.92}});
  });
  await page.goto(url);
  await page.locator('#engine button[value=""]').click();
  await page.locator('#key').fill('fake-test-only');
  await page.locator('#quick').click();
  await expect(page.locator('#heading')).toContainText('合并空格');
  await page.keyboard.press('Escape');
  expect(calls).toHaveLength(0);
  await page.locator('#quick').click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#message')).toContainText('已暂停');
  expect(calls).toHaveLength(3);
  expect(calls[0].state).toEqual({left:'New',right:'York'});
  expect(Object.keys(calls[0]).sort()).toEqual(['model','questions','state']);
  expect(calls[0].questions.spacing).toHaveProperty('type','choice');
  await expect(page.locator('#metrics')).toContainText('50%');
  await expect(page.locator('#quality')).toContainText('误采纳 1');
  await page.locator('#retry').click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#progress')).toContainText('3 / 30');
  await expect(page.locator('#metrics')).toContainText('33.3%');
  await page.screenshot({path:info.outputPath('mock-scores.png')});
  await page.locator('#cut').fill('95');
  await expect(page.locator('#quality')).toContainText('误采纳 0');
  await page.locator('#filters').getByText('弃权 1').click();
  await expect(page.locator('.row')).toHaveCount(1);
  await page.reload();
  await page.locator('#engine button[value=""]').click();
  await expect(page.locator('#key')).toHaveValue('');
  await expect(page.locator('#progress')).toContainText('3 / 30');
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('fake-test-only');
  await page.locator('#add').click();
  await page.locator('#content textarea').first().fill('你');
  await page.locator('#content textarea').last().fill('好');
  await page.locator('#content select').selectOption('join');
  await page.locator('#actions .primary').click();
  await expect(page.locator('#content pre')).toContainText('你');
  await page.keyboard.press('Escape');
  const output=page.waitForEvent('download');
  await page.locator('#export').click();
  const data=readFileSync(await (await output).path(),'utf8');
  expect(data).not.toContain('fake-test-only');
  expect(JSON.parse(data).suites[0].summary).toMatchObject({valid:3,correct:1,abstained:1,errors:0,total:31});
  await page.locator('.sample').last().click();
  await page.getByRole('button',{name:'删除自定义题'}).click();
  await page.getByRole('button',{name:'确认删除'}).click();
  await expect(page.locator('#total')).toHaveText('118 题');
  expect(calls).toHaveLength(4);
});

test('audio comparison pairs only answered cases and isolates provider credentials',async({page},info)=>{
  const calls=[];
  await page.route('**/api/systemone',route=>route.fulfill({json:{choice:'space',confidence:.88}}));
  await page.route('**/api/audio-jev',route=>{
    calls.push({data:route.request().postDataJSON(),auth:route.request().headers().authorization});
    return route.fulfill({json:{choice:'join',confidence:.75,probabilities:{join:.75,space:.2,unsure:.05}}});
  });
  await page.goto(url);
  await page.locator('#engine button[value=""]').click();
  await page.locator('#key').fill('fake-test-only');
  await page.locator('.single').first().click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#progress')).toContainText('1 / 30');
  await page.locator('#engine button[value="Qwen-Audio-3.1-Jev-Tiny"]').click();
  await expect(page.locator('#key')).toBeHidden();
  await page.locator('.sample').first().click();
  const wav=Buffer.alloc(3244);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(3200,40);
  await page.locator('#content input[type=file]').setInputFiles({name:'private-test.wav',mimeType:'audio/wav',buffer:wav});
  await expect(page.locator('#content h3').first()).toContainText('自选录音');
  await page.locator('#actions .primary').click();
  await expect(page.locator('#content')).toContainText('公共 Space');
  expect(calls).toHaveLength(0);
  await page.locator('#actions .primary').click();
  await expect(page.locator('#comparison')).toContainText('共同作答 1 题');
  await expect(page.locator('#comparison')).toContainText('分歧 1 题');
  await page.screenshot({path:info.outputPath('compare.png')});
  expect(calls[0].auth).toBeUndefined();
  expect(Object.keys(calls[0].data).sort()).toEqual(['audio','criteria','model','question']);
  expect(calls[0].data.model).toBe('Qwen-Audio-3.1-Jev-Tiny');
  expect(Buffer.from(calls[0].data.audio,'base64').length).toBe(wav.length);
  expect(calls[0].data.question).toContain('New');
  expect(JSON.stringify(calls)).not.toContain('private-test.wav');
  const output=page.waitForEvent('download');
  await page.locator('#export').click();
  const report=readFileSync(await (await output).path(),'utf8');
  expect(JSON.parse(report).suites[0].paired).toEqual({total:1,textCorrect:1,audioCorrect:0,disagree:1});
  for (const secret of [calls[0].data.audio,'fake-test-only','private-test.wav']){
    expect(report).not.toContain(secret);
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(secret);
  }
  await page.locator('#engine button').last().click();
  await expect(page.locator('#progress')).toContainText('0 / 30');
  await page.locator('.single').first().click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#progress')).toContainText('1 / 30');
  expect(calls[1].data.model).toBe('Qwen-Audio-3.1-Jev');
  await page.setViewportSize({width:390,height:850});
  await page.screenshot({path:info.outputPath('audio-390.png')});
  await page.locator('#filters').getByText('分歧 1').click();
  await expect(page.locator('.row')).toHaveCount(1);
});

test('audio comparison serializes available synthetic clips without sending text credentials',async({page})=>{
  const audio=[], errors=[];
  page.on('pageerror',err=>errors.push(String(err)));
  await page.route('**/api/**',route=>{
    const data=route.request().postDataJSON();
    const bytes=Buffer.from(data.audio,'base64');
    audio.push({header:bytes.toString('ascii',0,4),peak:bytes.subarray(44).some(v=>v>0),url:route.request().url()});
    return route.fulfill({json:{choice:Object.keys(data.criteria)[0],confidence:.91}});
  });
  await page.goto(url);
  const names=(await page.locator('html').getAttribute('data-clips')).split(',').filter(Boolean);
  test.skip(!names.length,'Optional speech examples are generated locally.');
  await page.locator('#engine button[value="Qwen-Audio-3.1-Jev-Tiny"]').click();
  for(const i of [0,2,4,5,11]){
    await page.locator('#groups button').nth(i).click();
    const n=await page.locator('.clip-tag').filter({hasText:'合成语音'}).count();
    if (!n) continue;
    await page.locator('#run').click();
    await expect(page.locator('#actions .primary')).toHaveText('确认发送 '+n+' 题');
    await page.locator('#actions .primary').click();
    await expect(page.locator('#message')).toContainText('已收到 '+n+' 道有效回答');
  }
  expect(errors).toEqual([]);
  expect(audio).toHaveLength(names.length);
  for (const item of audio) expect(item).toMatchObject({header:'RIFF',peak:true,url:new URL('/api/audio-jev',url).href});
});

test('Bailian text decisions compare Jev and isolate prompts, credentials and rule replay',async({page},info)=>{
  const calls=[];
  const faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.route('**/api/**',route=>{
    const req=route.request(), data=req.postDataJSON();
    calls.push({path:new URL(req.url()).pathname,headers:req.headers(),data});
    const choice=data.state.joined?'unsure':'join';
    return route.fulfill({json:{choice,confidence:.95}});
  });
  await page.goto(url);
  // Existing results from the original localStorage schema.
  await page.evaluate(()=>{
    const score={choice:'space',confidence:.96,ms:364};
    localStorage.setItem('maw:jev:bench:v1',JSON.stringify({model:'jev-latest',runs:{
      'jev-latest':{'spacing-01':score,'spacing-06':score,'spacing-11':score}
    }}));
  });
  await page.reload();
  await expect(page.locator('[value="bailian"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#region')).toBeHidden();
  await expect(page.locator('#workspace')).toBeHidden();
  await expect(page.locator('#bailianKey')).toBeEnabled();
  await page.locator('.workspace').screenshot({path:info.outputPath('bailian-default.png')});
  await page.locator('#engine button[value=""]').click();
  await expect(page.locator('#recall')).toContainText('0/1');
  await page.locator('#filters').getByText('漏复核 1').click();
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(page.locator('.row')).toContainText('every');
  await page.locator('#replay').click();
  await expect(page.locator('#content')).toContainText('33.3% → 66.7%');
  await expect(page.locator('#content')).toContainText('改错 0');
  await page.keyboard.press('Escape');
  await page.locator('#key').fill('fake-typesafe');
  await page.locator('[value="bailian"]').click();
  await expect(page.locator('#key')).toBeHidden();
  await expect(page.locator('#bailianKey')).toHaveValue('');
  await expect(page.locator('#progress')).toContainText('0 / 30');
  await page.locator('#bailianAdvanced summary').click();
  await page.locator('#region').selectOption('singapore');
  await page.locator('#bailianAdvanced summary').click();
  await page.locator('#quick').click();
  await expect(page.locator('#message')).toContainText('新加坡必填');
  await page.locator('#workspace').fill('llm-test');
  await page.locator('#bailianKey').fill('fake-bailian');
  await page.locator('.single').first().click();
  await expect(page.locator('#content')).toContainText('llm-test.ap-southeast-1.maas.aliyuncs.com');
  await page.keyboard.press('Escape');
  expect(calls).toHaveLength(0);
  await page.locator('.single').first().click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#comparison')).toContainText('分歧 1 题');
  expect(calls[0]).toMatchObject({path:'/api/bailian',headers:{authorization:'Bearer fake-bailian','x-bailian-region':'singapore','x-bailian-workspace':'llm-test'}});
  expect(calls[0].data.model).toBe('decision-model');
  expect(calls[0].data.state).toEqual({left:'New',right:'York'});
  await page.locator('#variant').selectOption('review');
  await expect(page.locator('#progress')).toContainText('0 / 30');
  await page.locator('.single').nth(5).click();
  await expect(page.locator('#content')).toContainText('everyday');
  await page.locator('#actions .primary').click();
  await expect(page.locator('#recall')).toContainText('1/1');
  expect(calls[1].data.state).toEqual({left:'every',right:'day',joined:'everyday',spaced:'every day'});
  expect(Object.keys(calls[1].data).sort()).toEqual(['model','questions','state']);
  expect(calls[1].data.questions.spacing.instructions).not.toContain('everyday');
  const output=page.waitForEvent('download');
  await page.locator('#export').click();
  const report=readFileSync(await (await output).path(),'utf8');
  expect(JSON.parse(report)).toMatchObject({model:'decision-model',spacingPrompt:'review-v1'});
  for(const key of ['fake-typesafe','fake-bailian']){
    expect(report).not.toContain(key);
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(key);
  }
  await page.locator('#engine button[value=""]').click();
  await page.locator('.single').nth(5).click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#comparison')).toContainText('共同作答 1 题');
  expect(calls[2].path).toBe('/api/systemone');
  expect(calls[2].headers.authorization).toBe('Bearer fake-typesafe');
  expect(calls[2].headers['x-bailian-workspace']).toBeUndefined();
  await page.locator('[value="bailian"]').click();
  await expect(page.locator('#comparison')).toContainText('共同作答 1 题');
  for(const width of [1340,805,390,320]){
    await page.setViewportSize({width,height:940});
    if(width===390)await page.locator('[data-tool-theme]').click();
    const sizes=await page.evaluate(()=>{
      const els=[...document.querySelectorAll('.setup,#experiment,#engine,.workspace,.layout,.bar,#table')];
      const rect=id=>document.querySelector(id).getBoundingClientRect();
      return {overflow:Math.max(...els.map(e=>e.scrollWidth-e.clientWidth)),gap:rect('#region').top-rect('#intro').bottom};
    });
    expect(sizes.overflow).toBeLessThanOrEqual(1);
    expect(sizes.gap).toBeGreaterThanOrEqual(8);
    await page.screenshot({path:info.outputPath('bailian-'+width+'.png')});
  }
  await page.reload();
  await expect(page.locator('#progress')).toContainText('1 / 30');
  await page.locator('#engine button[value=""]').click();
  await expect(page.locator('#progress')).toContainText('3 / 30');
  await page.locator('[value="bailian"]').click();
  await expect(page.locator('#progress')).toContainText('1 / 30');
  await expect(page.locator('#bailianKey')).toHaveValue('');
  expect(faults).toEqual([]);
});
