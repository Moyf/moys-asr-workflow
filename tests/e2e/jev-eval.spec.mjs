import {test, expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {PYTHON_RUNNER} from './helpers.mjs';

let server, url;
test.beforeAll(async()=>{
  server = spawn(PYTHON_RUNNER.command,[...PYTHON_RUNNER.prefixArgs,'-B','tools/jev-eval/serve.py','--port','0','--no-browser'],{
    windowsHide:true, env:{...process.env,LOCALAPPDATA:resolve(test.info().outputDir,'isolated-keys')}
  });
  const [line] = await once(server.stdout,'data');
  url = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/jev-eval\/index.html/)[0];
});
test.afterAll(async()=>{
  if(server && server.exitCode===null){
    const done = once(server,'exit');
    server.kill(); await done;
  }
});

test('local report compares matched variants, isolates failure counts and omits source from copies',async({page},info)=>{
  const errors=[], requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{requests.push(route.request().url());return route.abort();});
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text}}});
  });
  await page.goto(url);
  await page.locator('#reportLink').click();
  await expect(page.locator('#reportEmpty')).toBeVisible();
  await expect(page.locator('#reportCopy')).toBeDisabled();
  await page.evaluate(()=>{
    const hit=(choice,ms)=>({choice,ms,confidence:.98});
    const scores={
      'decision-model':{'spacing-01':hit('space',350),'spacing-02':hit('join',550),'spacing-03':{error:'private failure'}},
      'jev-latest':{'spacing-01':hit('join',300),'spacing-02':hit('space',400),'spacing-03':hit('join',720)},
      'gpt-6-luna@low':{'spacing-01':hit('space',900),'spacing-02':hit('join',1600)},
      'gpt-6-luna@max':{'spacing-01':hit('space',3670),'spacing-02':hit('space',3120)},
      'decision-model:spacing-review-v1':{'spacing-02':hit('space',100)},
      'gpt-6-luna@low:spacing-review-v1':{'spacing-01':hit('space',300)}
    };
    localStorage.setItem('maw:jev:bench:v1',JSON.stringify({runs:scores}));
  });
  await page.reload();
  await expect(page.locator('#reportMeta')).toContainText('4 个模型配置');
  await expect(page.locator('#reportMeta')).toContainText('2 个共同有效题次');
  await expect(page.locator('#modelResults tbody tr')).toHaveCount(4);
  const top=page.locator('#modelResults tbody tr').first();
  await expect(top).toContainText('阿里云百炼');
  await expect(top).toContainText('2 / 2');
  await expect(top).toContainText('450 ms');
  await expect(top.locator('td').last()).toHaveText('1');
  await expect(page.locator('#caseResults details')).toHaveCount(2);
  await page.locator('#caseResults summary').first().click();
  await expect(page.locator('details[open] .case-answer')).toHaveCount(4);
  await page.locator('#reportCopy').click();
  const copied=await page.evaluate(()=>window.copied);
  expect(copied).toContain('Luna · low');
  expect(copied).not.toContain('New');
  expect(copied).not.toContain('private failure');
  for(const width of [1340,805,390,320]){
    await page.setViewportSize({width,height:1000});
    if(width===390) await page.locator('[data-tool-theme]').click();
    const sizes=await page.evaluate(()=>{
      const rect=sel=>document.querySelector(sel).getBoundingClientRect();
      return {overflow:document.body.scrollWidth-innerWidth,
        gap:rect('#reportPrint').left-rect('#reportCopy').right,
        min:Math.min(...Array.from(document.querySelectorAll('#reportPage *')).filter(el=>el.getClientRects().length).map(el=>parseFloat(getComputedStyle(el).fontSize)))};
    });
    expect(sizes.overflow).toBeLessThanOrEqual(1);
    expect(sizes.gap).toBeGreaterThanOrEqual(8);
    expect(sizes.min).toBeGreaterThanOrEqual(11);
    await page.screenshot({path:info.outputPath('report-'+width+'.png')});
  }
  await page.locator('#reportScope').selectOption('own');
  await expect(page.locator('#modelResults tbody tr').filter({hasText:'jev-latest'})).toContainText('1 / 3');
  await expect(page.locator('#modelResults tbody tr').filter({hasText:'阿里云百炼'})).toContainText('2 / 3');
  await page.locator('#reportModels button').filter({hasText:'Luna · max'}).click();
  await expect(page.locator('#modelResults tbody tr')).toHaveCount(3);
  await page.locator('#sceneResults button').filter({hasText:'优先复核'}).click();
  await expect(page.locator('#reportMeta')).toContainText('0 个共同有效题次');
  await page.locator('#reportScope').selectOption('common');
  await expect(page.locator('#reportBasis')).toContainText('没有共同有效');
  await page.locator('#reportLink').click();
  await expect(page.locator('#benchPage')).toBeVisible();
  await expect(page.locator('#progress')).toContainText('2 / 30');
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('DeepSeek prices only metered answers and compares the same questions with Luna',async({page},info)=>{
  const calls=[];
  await page.route('**/api/**',async route=>{
    const req=route.request(), data=req.postDataJSON();
    calls.push({path:new URL(req.url()).pathname,data,auth:req.headers().authorization});
    const luna=data.model==='gpt-6-luna';
    const nano=luna?119000:[812000,1624000,null][calls.length-1];
    const bill={currency:luna?'USD':'CNY',nano,input:1000,cached:600,output:100,writes:0,tier:luna?'standard':'off-peak'};
    return route.fulfill({json:{choice:'space',confidence:null,...(nano?{bill}:{})}});
  });
  await page.goto(url);
  const run=async(i,host)=>{
    await page.locator('.single').nth(i).click();
    await expect(page.locator('#content')).toContainText(host);
    await page.locator('#actions .primary').click();
    await expect(page.locator('#progress')).toContainText((i+1)+' / 30');
  };
  await page.locator('#engine [value="deepseek"]').click();
  await expect(page.locator('#dsEffort')).toHaveValue('none');
  await page.locator('#dsKey').fill('fake-ds');
  for(let i=0;i<3;i++)await run(i,'api.deepseek.com');
  expect(calls[0]).toMatchObject({path:'/api/deepseek',auth:'Bearer fake-ds',data:{model:'deepseek-flash',reasoning:{effort:'none'}}});
  await expect(page.locator('#costTotal')).toHaveText('¥0.002436');
  await expect(page.locator('#costMean')).toHaveText('¥0.001218');
  await expect(page.locator('#costCoverage')).toContainText('2 / 3');
  await page.locator('.single').first().click();
  await expect(page.locator('#content')).toContainText('命中 600');
  await page.locator('#close').click();
  for(const width of [1320,390]){
    await page.setViewportSize({width,height:960});
    await page.emulateMedia({colorScheme:width===390?'dark':'light'});
    const layout=await page.evaluate(()=>{
      const rect=id=>document.getElementById(id).getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth-innerWidth,
        gap:Math.max(rect('dsEffort').left-rect('dsModel').right,rect('dsEffort').top-rect('dsModel').bottom),
        hit:rect('dsModel').height};
    });
    expect(layout.overflow).toBeLessThanOrEqual(0);
    expect(layout.gap).toBeGreaterThanOrEqual(8);
    expect(layout.hit).toBeGreaterThanOrEqual(32);
    await page.locator('.workspace').screenshot({path:info.outputPath('deepseek-'+width+'.png')});
  }
  await page.locator('#dsModel').selectOption('deepseek-v4-pro');
  await page.locator('#dsEffort').selectOption('max');
  await expect(page.locator('#costTotal')).toHaveText('—');
  await page.locator('#engine [value="luna"]').click();
  await expect(page.locator('#openaiKey')).toHaveValue('');
  await page.locator('#openaiKey').fill('fake-openai');
  await run(0,'api.openai.com');
  await expect(page.locator('#costTotal')).toHaveText('$0.000119');
  await page.locator('#opponent').selectOption('deepseek-flash@none');
  await expect(page.locator('#comparison')).toContainText('共同作答 1 题');
  await page.reload();
  await page.setViewportSize({width:1320,height:920});
  await page.locator('#reportLink').click();
  const table=page.locator('#modelResults');
  await expect(table).toContainText('¥0.000812');
  await expect(table).toContainText('$0.000119');
  await page.locator('#reportScope').selectOption('own');
  await expect(table).toContainText('¥0.001218');
  await page.screenshot({path:info.outputPath('prices.png')});
  expect(calls).toHaveLength(4);
  expect(await page.evaluate(()=>localStorage.getItem('maw:jev:bench:v1'))).not.toContain('fake-');
});

test('Luna keeps effort, comparison and remembered credentials separate',async({page},info)=>{
  const calls=[];
  let saved=false;
  await page.route('**/jev-eval/index.html',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace(/data-key-session="[^"]*"/,'data-key-session="fake-session"')
      .replace(/data-saved="[^"]*"/,'data-saved="'+(saved?'openai':'')+'"');
    await route.fulfill({response,body});
  });
  await page.route('**/api/**',async route=>{
    const req=route.request(), data=req.postDataJSON(), headers=req.headers();
    calls.push({path:new URL(req.url()).pathname,headers,data});
    if(req.url().endsWith('/forget')){saved=false;return route.fulfill({json:{}});}
    if(headers['x-jev-key']==='remember') saved=true;
    return route.fulfill({json:{choice:data.reasoning?.effort==='max'?'join':'space',confidence:null,remembered:saved}});
  });
  await page.goto(url);
  const run=async()=>{
    await page.locator('.single').first().click();
    await expect(page.locator('#content')).toContainText('api.openai.com');
    await page.locator('#actions .primary').click();
    await expect(page.locator('#progress')).toContainText('1 / 30');
  };
  await page.locator('[value="luna"]').click();
  await expect(page.locator('#effort')).toHaveValue('medium');
  await expect(page.locator('#effort option')).toHaveCount(6);
  await expect(page.locator('.threshold')).toBeHidden();
  await page.locator('#openaiKey').fill('fake-luna');
  await run();
  expect(calls[0]).toMatchObject({path:'/api/luna',headers:{authorization:'Bearer fake-luna','x-jev-key':'remember','x-jev-session':'fake-session'},
    data:{model:'gpt-6-luna',reasoning:{effort:'medium'},state:{left:'New',right:'York'}}});
  expect(Object.keys(calls[0].data).sort()).toEqual(['model','questions','reasoning','state']);
  await expect(page.locator('#openaiKey')).toHaveValue('');
  await page.reload();
  await page.locator('.single').first().click();
  await expect(page.locator('#message')).toContainText('请先粘贴百炼');
  await page.locator('[value="luna"]').click();
  await expect(page.locator('#keyStatus')).toContainText('已保存 OpenAI');
  await page.locator('#effort').selectOption('max');
  await expect(page.locator('#progress')).toContainText('0 / 30');
  await run();
  expect(calls[1].headers.authorization).toBeUndefined();
  expect(calls[1].headers['x-jev-key']).toBe('use');
  expect(calls[1].data.reasoning.effort).toBe('max');
  await page.locator('#opponent').selectOption('gpt-6-luna@medium');
  await expect(page.locator('#comparison')).toContainText('分歧 1 题');
  const pending=page.waitForEvent('download');
  await page.locator('#export').click();
  const report=readFileSync(await (await pending).path(),'utf8');
  expect(JSON.parse(report)).toMatchObject({model:'gpt-6-luna',reasoning:{effort:'max'},source:'openai'});
  for(const v of ['fake-luna','fake-session']){
    expect(report).not.toContain(v);
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(v);
  }
  for(const width of [1340,805,390,320]){
    await page.setViewportSize({width,height:930});
    if(width===390)await page.locator('[data-tool-theme]').click();
    const layout=await page.evaluate(()=>{
      const rect=id=>document.querySelector(id).getBoundingClientRect();
      return {overflow:document.body.scrollWidth-innerWidth,gap:rect('#keyTools').top-rect('#setup').bottom,
        control:rect('#effort').height};
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.gap).toBeGreaterThanOrEqual(8);
    expect(layout.control).toBeGreaterThanOrEqual(32);
    await page.screenshot({path:info.outputPath('luna-'+width+'.png')});
  }
  await page.locator('#forgetKey').click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#forgetKey')).toBeHidden();
  expect(calls[2]).toMatchObject({path:'/api/forget',data:{provider:'openai'}});
  await page.locator('#rememberKey').uncheck();
  await page.locator('#effort').selectOption('none');
  await page.locator('#openaiKey').fill('fake-new');
  await run();
  expect(calls[3].headers['x-jev-key']).toBeUndefined();
  expect(calls[3].data.reasoning.effort).toBe('none');
});

test('merge separator benchmarks isolate source, timing, context and provider',async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      async writeText(value){window.copiedReport=value;}
    }});
  });
  const calls=[];
  const project={id:'fixture',name:'工程实录',rows:{
    adjacent:[['comma','仅供评分','首先打开设置','然后点击保存',280,{cue:2,nextCue:3,startMs:0,endMs:1200},{contextBefore:'前一句',contextAfter:'后一句'}]],
    restore:[['space','从原文还原','前'.repeat(50)+'New','York'+'后'.repeat(50),0,null,{contextAfter:'后'.repeat(52)}]]
  }};
  await page.route('**/jev-eval/index.html',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace('id="projectBank">null','id="projectBank">'+JSON.stringify(project));
    await route.fulfill({response,body});
  });
  await page.route('**/api/{bailian,systemone}',route=>{
    const body=route.request().postDataJSON();
    calls.push(body);
    return route.fulfill({json:{choice:(body.state.gapMs===280)!==!!body.state.contextBefore?'comma':'join',confidence:.88}});
  });
  await page.goto(url);
  await page.locator('#bailianKey').fill('fake-demo');
  const run=async()=>{
    await page.locator('.single').first().click();
    await page.locator('#actions .primary').click();
    await expect(page.locator('#progress')).toContainText('1 / 1');
  };
  await run();
  expect(calls[0].state).toEqual({left:'首先打开设置',right:'然后点击保存'});
  expect(Object.keys(calls[0].questions.separator.criteria)).toEqual(['join','comma','space']);
  expect(JSON.stringify(calls[0])).not.toContain('仅供评分');
  await page.locator('#seamMode').selectOption('timed');
  await expect(page.locator('#progress')).toContainText('0 / 1');
  await run();
  expect(calls[1].state).toEqual({...calls[0].state,gapMs:280});
  await expect(page.locator('#seamScore')).toContainText('纯文字 0% · 含间隔 100%');
  await page.locator('.sample').click();
  await expect(page.locator('.joined')).toHaveText('首先打开设置，然后点击保存');
  await page.keyboard.press('Escape');
  await page.locator('#engine button[value=""]').click();
  await page.locator('#key').fill('fake-demo');
  await expect(page.locator('#progress')).toContainText('0 / 1');
  await run();
  expect(calls[2].state).toEqual(calls[1].state);
  await page.locator('#engine button[value="bailian"]').click();
  await expect(page.locator('#comparison')).toContainText('共同作答 1 题');
  await page.locator('#seamMode').selectOption('text');
  await expect(page.locator('#comparison')).toContainText('暂无共同成绩');
  await page.locator('#groups button').nth(1).click();
  await run();
  expect(calls[3].state).toEqual({left:'前'.repeat(45)+'New',right:'York'+'后'.repeat(44)});
  await page.locator('#seamMode').selectOption('context');
  await run();
  expect(calls[4].state).toEqual({...calls[3].state,contextAfter:'后'.repeat(48)});
  await page.locator('#groups button').first().click();
  await expect(page.locator('#progress')).toContainText('0 / 1');
  await expect(page.locator('.neighbor')).toHaveCount(2);
  await run();
  expect(calls[5].state).toEqual({...calls[0].state,contextBefore:'前一句',contextAfter:'后一句'});
  await expect(page.locator('#seamScore')).toContainText('改对 1 · 改错 0');
  await page.locator('#filters').getByText('上下文改判 1').click();
  await expect(page.locator('.seam-change')).toContainText('直接拼接 → 加逗号');
  await page.locator('#seamMode').selectOption('timedContext');
  await run();
  expect(calls[6].state).toEqual({...calls[5].state,gapMs:280});
  await expect(page.locator('#seamScore')).toContainText('改对 0 · 改错 1');
  await page.locator('#copyResults').click();
  const report=await page.evaluate(()=>window.copiedReport);
  expect(report).toContain('前一句\t后一句');
  expect(report).toContain('加逗号 88%');
  expect(report).toContain('间隔与上下文');
  expect(report).not.toContain('fake-demo');
  expect(report).not.toContain('仅供评分');
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')};});
  await page.locator('#copyResults').click();
  await expect(page.locator('#content textarea')).toHaveValue(report);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('#progress')).toContainText('1 / 1');
  await page.locator('#seamMode').selectOption('timedContext');
  await expect(page.locator('#seamScore')).toContainText('改对 0 · 改错 1');
});

test('OCR scenarios send only decision inputs and distinguish false accepts from missed terms',async({page})=>{
  const calls=[];
  await page.route('**/api/bailian',route=>{
    const body=route.request().postDataJSON();
    calls.push(body);
    const q=Object.values(body.questions)[0];
    const choice=['reject','keep','keep'][calls.length-1] || Object.keys(q.criteria)[0];
    return route.fulfill({json:{choice,confidence:.96}});
  });
  await page.goto(url);
  await page.locator('#bank').selectOption('hotwords');
  await expect(page.locator('#total')).toHaveText('32 题');
  await expect(page.locator('#engine button[value^="Qwen-Audio"]').first()).toBeDisabled();
  await page.locator('#bailianKey').fill('fake-demo');
  for(const [i,key] of ['termfilter','termspan','termvariant','homophone'].entries()){
    await page.locator('#groups button').nth(i).click();
    await expect(page.locator('.row')).toHaveCount(8);
    for(let j=0;j<(i===0?3:1);j++){
      await page.locator('.single').nth(j).click();
      await page.locator('#actions .primary').click();
      await expect(page.locator('#progress')).toContainText((j+1)+' / 8');
      const body=calls.at(-1);
      expect(Object.keys(body.questions)).toEqual([key]);
      expect(Object.keys(body).sort()).toEqual(['model','questions','state']);
      expect(Object.keys(body.state)).not.toEqual(expect.arrayContaining(['expected']));
      if(key==='termfilter') expect(Object.keys(body.state)).toEqual(['word','context','hits']);
      if(key==='termspan') expect(body.state.source).toContain(body.state.word);
    }
  }
  await page.locator('#groups button').first().click();
  for(const label of ['误收','漏收','漏复核']){
    await page.locator('#filters').getByText(label+' 1',{exact:true}).click();
    await expect(page.locator('.row')).toHaveCount(1);
  }
  await page.locator('#bank').selectOption('edit');
  await expect(page.locator('#engine button[value^="Qwen-Audio"]').first()).toBeEnabled();
});

test('editing bank keeps four choice presets independent of the old bank',async({page},info)=>{
  const calls=[];
  await page.route('**/api/bailian',route=>{
    const body=route.request().postDataJSON();
    calls.push(body);
    const q=Object.values(body.questions)[0];
    return route.fulfill({json:{choice:Object.keys(q.criteria)[0],confidence:.9}});
  });
  await page.goto(url);
  await page.locator('#bank').selectOption('edit');
  await expect(page.locator('#total')).toHaveText('32 题');
  await page.locator('#bailianKey').fill('fake-demo');
  for (const [i,key] of ['split','emphasis','emoji','merge'].entries()) {
    await page.locator('#groups button').nth(i).click();
    await expect(page.locator('.row')).toHaveCount(8);
    await page.locator('.single').first().click();
    await page.locator('#actions .primary').click();
    await expect(page.locator('#progress')).toContainText('1 / 8');
    expect(Object.keys(calls[i].questions)).toEqual([key]);
    expect(Object.keys(calls[i]).sort()).toEqual(['model','questions','state']);
  }
  await page.locator('#bank').selectOption('base');
  await expect(page.locator('#progress')).toContainText('0 / 30');
  await page.locator('#bank').selectOption('edit');
  await expect(page.locator('#progress')).toContainText('1 / 8');
  await page.screenshot({path:info.outputPath('editing.png')});
});

test('custom JSON validates, previews, scores, copies and isolates both text services',async({page},info)=>{
  const calls=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/{bailian,systemone}',route=>{
    const body=route.request().postDataJSON();
    calls.push(body);
    return route.fulfill({json:{choice:'A',confidence:.95}});
  });
  await page.goto(url);
  await page.locator('#bailianKey').fill('fake-demo');
  await page.locator('#jsonCase').click();
  const editor=page.locator('#jsonEditor'), ref=page.locator('#jsonReference');
  const example=JSON.parse(await editor.inputValue());
  expect(example.state.A).toBe('今天我们来看看｜如何使用达芬奇进行视频剪辑');
  expect(Object.keys(example.questions.split.criteria)).toEqual(['A','B','C','keep']);
  for(const input of ['{','{}',JSON.stringify({...example,apiKey:'fake-demo'}),JSON.stringify({state:{},questions:{a:{},b:{}}})]){
    await editor.fill(input);
    await expect(page.locator('#jsonStatus')).toHaveClass('bad');
    await expect(page.locator('#actions .primary')).toBeDisabled();
  }
  const custom={state:{count:0,context:['片段一','片段二'],nested:{test:true}},questions:{my_Split2:example.questions.split}};
  await page.locator('#content input[type=file]').setInputFiles({name:'example.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(custom))});
  await expect(ref).toBeEnabled();
  await ref.selectOption('B');
  await page.getByRole('button',{name:'格式化'}).click();
  await expect(ref).toHaveValue('B');
  const file=page.waitForEvent('download');
  await page.getByRole('button',{name:'下载 JSON'}).click();
  expect(JSON.parse(readFileSync(await (await file).path(),'utf8'))).toEqual(custom);
  for(const width of [1340,390,320]){
    await page.setViewportSize({width,height:850});
    if(width===390)await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
    const sizes=await page.evaluate(()=>{
      const rect=id=>document.querySelector(id).getBoundingClientRect();
      return {gap:rect('#jsonReference').top-rect('#jsonEditor').bottom,
        height:rect('#actions .primary').height,overflow:Math.max(...['body','#modal','#content','#actions'].map(id=>{
          const el=document.querySelector(id);return el.scrollWidth-el.clientWidth;
        }))};
    });
    expect(sizes.overflow).toBeLessThanOrEqual(1);
    expect(sizes.gap).toBeGreaterThanOrEqual(8);
    expect(sizes.height).toBeGreaterThanOrEqual(32);
    await page.screenshot({path:info.outputPath('json-'+width+'.png')});
  }
  await page.locator('#actions .primary').click();
  await expect(page.locator('#content pre')).toContainText('my_Split2');
  expect(calls).toHaveLength(0);
  await page.locator('#actions .primary').click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('.row.wrong')).toHaveCount(1);
  expect(calls[0]).toEqual({model:'decision-model',...custom});
  await page.locator('.sample').click();
  await page.locator('#content select').selectOption('A');
  await page.keyboard.press('Escape');
  await expect(page.locator('.row.ok')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('#bank')).toHaveValue('custom');
  await expect(page.locator('.row.ok')).toHaveCount(1);
  await page.locator('#engine button[value=""]').click();
  await page.locator('#key').fill('fake-jev');
  await page.locator('#run').click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('.row.ok')).toHaveCount(1);
  expect(calls[1]).toEqual({model:'jev-latest',...custom});
  await page.locator('.sample').click();
  await page.getByText('用这道题的 JSON 出新题').click();
  expect(JSON.parse(await editor.inputValue())).toEqual(custom);
  await editor.fill(JSON.stringify({...custom,state:{text:'another'}}));
  await ref.selectOption('keep');
  await page.locator('#actions .primary').click();
  await expect(page.locator('#progress')).toContainText('1 / 2');
  await page.getByText('删除自定义题').click();
  await page.getByText('确认删除').click();
  await expect(page.locator('#progress')).toContainText('1 / 1');
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('fake-');
  expect(errors).toEqual([]);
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
  await expect(page.locator('#workspace, #region, #bailianAdvanced')).toHaveCount(0);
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
  await page.locator('#quick').click();
  await expect(page.locator('#message')).toContainText('请先粘贴百炼');
  await page.locator('#bailianKey').fill('fake-bailian');
  await page.locator('.single').first().click();
  await expect(page.locator('#content')).toContainText('阿里云百炼');
  await page.keyboard.press('Escape');
  expect(calls).toHaveLength(0);
  await page.locator('.single').first().click();
  await page.locator('#actions .primary').click();
  await expect(page.locator('#comparison')).toContainText('分歧 1 题');
  expect(calls[0]).toMatchObject({path:'/api/bailian',headers:{authorization:'Bearer fake-bailian','x-bailian-region':'beijing'}});
  expect(calls[0].headers['x-bailian-workspace']).toBeUndefined();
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
      return {overflow:Math.max(...els.map(e=>e.scrollWidth-e.clientWidth)),gap:rect('.notice').top-rect('#setup').bottom};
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
