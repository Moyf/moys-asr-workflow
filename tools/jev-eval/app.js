'use strict';
(() => {
const $ = id => document.getElementById(id);
const node = (tag, text, cls = '') => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};
function button(text, action, cls = '', disabled = false) {
  const b = node('button', text, cls);
  b.type = 'button';
  b.onclick = action;
  b.disabled = disabled;
  return b;
}
const online = document.documentElement.dataset.jevService === 'true' &&
  location.hostname === '127.0.0.1' && location.protocol === 'http:';
const storageKey = 'maw:jev:bench:v1';
const percent = (n, d) => d ? (100 * n / d).toFixed(1).replace(/\.0$/, '') + '%' : '—';
const label = (s, value) => s.labels[value] ?? value;
let engine = '', bailian = true, llm = '';
const service = document.documentElement.dataset;
const keySession = online && service.keySession;
const remembered = new Set((service.saved || '').split(',').filter(Boolean));
const isDS = () => llm==='deepseek';
const effort = () => $(isDS()?'dsEffort':'effort').value;
const apiModel = () => isDS() ? $('dsModel').value : 'gpt-6-luna';
const provider = () => isDS()?'deepseek':llm?'openai':bailian?'bailian':'typesafe';
const activeKey = () => $(isDS()?'dsKey':llm?'openaiKey':bailian?'bailianKey':'key');
const providerName = () => isDS()?'DeepSeek':llm?'OpenAI':bailian?'百炼':'TypeSafe';
const canUseLuna = online && service.luna==='true';
const canUseLLM = () => isDS() ? online && service.deepseek==='true' : canUseLuna;
for(const option of $('effort').options) $('opponent').add(new Option('Luna · '+option.value,'gpt-6-luna@'+option.value));
for(const m of $('dsModel').options) for(const e of $('dsEffort').options){
  $('opponent').add(new Option('DeepSeek '+m.text+' · '+e.value,m.value+'@'+e.value));
}
function updateKeyTools(){
  $('keyTools').hidden=!keySession || !!engine;
  if(engine || !online) return;
  const saved=remembered.has(provider());
  $('forgetKey').hidden=!saved;
  $('rememberKey').disabled=$('forgetKey').disabled=running;
  $('keyStatus').textContent=saved?'已保存 '+providerName()+' 密钥':'';
  activeKey().placeholder=saved?'留空使用本机密钥，输入新密钥可替换':
    (bailian?'可用千问转写密钥':'输入 '+providerName()+' 密钥');
}
$('forgetKey').onclick=()=>{
  const id=provider(), input=activeKey(), name=providerName();
  modal('忘记 '+name+' 密钥？',[node('p','仅删除评测站在这台电脑上保存的 '+name+' 密钥。保留评测成绩。')],[
    button('取消',closeModal),button('忘记密钥',async()=>{
      closeModal();
      try{
        const res=await fetch('/api/forget',{method:'POST',redirect:'error',
          headers:{'Content-Type':'application/json','X-Jev-Key':'forget','X-Jev-Session':keySession},
          body:JSON.stringify({provider:id})});
        if(!res.ok) throw Error();
        remembered.delete(id);input.value='';updateKeyTools();notice('已忘记 '+name+' 密钥。');
      }catch{notice('未能删除本机密钥，请刷新后重试。',true);}
    },'primary')
  ]);
};
const canUseBailian = online && document.documentElement.dataset.bailian === 'true';
const enhanced = () => !engine && $('variant').value === 'review';
const variantId = (name, spacing) => enhanced() && spacing ? name + ':spacing-review-v1' : name;
const seamInputs = {
  text:{name:'纯文字',suffix:''},
  timed:{name:'含间隔',suffix:':seam-timed-v1',timed:true},
  context:{name:'含上下文',suffix:':seam-context-v1',context:true},
  timedContext:{name:'间隔与上下文',suffix:':seam-timed-context-v1',timed:true,context:true}
};
const seamInput = () => seamInputs[engine?'text':$('seamMode').value];
const seamScores = (x,mode) => runs[model()+seamInputs[mode].suffix]?.[x.id];
const byInput = x => Object.fromEntries(Object.keys(seamInputs).map(k=>[k,seamScores(x,k) || null]));
const scoreId = (name,id,allowReview=true) => id.startsWith('sep-')
  ? name+seamInput().suffix : variantId(name,allowReview && id.startsWith('spacing-'));
const runId = s => scoreId(model(),s.id+'-');
const opponent = () => llm && $('opponent').value!=='typesafe' ? $('opponent').value : textModel();
const baselineId = x => scoreId(opponent(),x.id,bailian || llm);
const baseline = x => runs[baselineId(x)]?.[x.id];
const compare = () => engine || bailian || llm || (enhanced() && current.id==='spacing');
const textModel = () => $('model').value.trim();
const model = () => engine || (llm?apiModel()+'@'+effort():bailian?'decision-model':textModel());
const modes = [...$('engine').querySelectorAll('button')];
const ready = x => !engine || audioJev.has(x);
function paired(list) {
  const common = list.filter(x=>result(x)?.choice && baseline(x)?.choice);
  const correct = fn => common.filter(x=>fn(x).choice===expected(x)).length;
  return {total:common.length,textCorrect:correct(baseline),[engine?'audioCorrect':'candidateCorrect']:correct(result),
    disagree:common.filter(x=>baseline(x).choice!==result(x).choice).length};
}
function showPairing(list) {
  const v=paired(list);
  const left=llm?$('opponent').selectedOptions[0].text:engine||bailian?textModel():'原版';
  const right=llm?(isDS()?'DeepSeek '+$('dsModel').selectedOptions[0].text:'Luna')+' · '+effort():engine?'音频':bailian?'百炼':'新版';
  $('comparison').textContent = v.total
    ? '共同作答 '+v.total+' 题　/　'+left+' · '+percent(v.textCorrect,v.total)+'　/　'+right+' · '+percent(v.audioCorrect??v.candidateCorrect,v.total)+'　/　分歧 '+v.disagree+' 题'
    : '暂无共同成绩。'+(llm?'选择已有成绩的对照模型，可查看同题准确率和分歧。':engine?'先在「Jev · 文本」测配音题。':bailian?'可与「Jev · 文本」相同指令下的成绩对比。':'可与当前模型原版成绩对比。');
  if(bailian && enhanced() && current.id==='spacing'){
    const both=list.filter(x=>result(x)?.choice && runs[model()]?.[x.id]?.choice);
    if(both.length) $('comparison').textContent+='　百炼原版 → 新版（'+both.length+' 题） '+percent(both.filter(x=>runs[model()][x.id].choice===expected(x)).length,both.length)+' → '+percent(both.filter(x=>status(x)==='ok').length,both.length);
  }
}
const validModel = () => /^jev-[a-zA-Z0-9._-]{1,80}$/.test(textModel());
const banks = {base:suites, edit:jevEditing.build('edit'), hotwords:jevEditing.build('hot-v1',jevEditing.hotwords), custom:[]};
const project = JSON.parse($('projectBank').textContent);
if(project){
  banks.project=jevEditing.build(project.id,project.rows);
  $('bank').add(new Option(project.name,'project'),0);
  $('bank').value='project';
  if(project.hotwords){
    const {id,name,rows}=project.hotwords;
    banks.ocrProject=jevEditing.build(id,rows);
    $('bank').add(new Option(name,'ocrProject'),0);
    if(!project.rows.adjacent) $('bank').value='ocrProject'; // Keep older OCR packages on their original landing view.
  }
}
const groups=()=>banks[$('bank').value];
let filter = 'all', running = false, stop = false;
let runs = {}, additions = [], ref = {};
function warn() {
  $('storage').hidden = false;
  $('storage').textContent = '本机存储不可用，请在离开前导出报告。';
}
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
  for(const id of ['effort','dsModel','dsEffort']){
    if([...$(id).options].some(o=>o.value===saved[id])) $(id).value=saved[id];
  }
  if (saved.remember===false) $('rememberKey').checked=false;
  if (saved.model) $('model').value = saved.model;
  runs = saved.runs || {};
  additions = saved.additions || [];
  ref = saved.ref || {};
  if(Array.isArray(saved.custom)) banks.custom=saved.custom;
  if(Object.hasOwn(banks,saved.bank) && banks[saved.bank].length) $('bank').value=saved.bank;
} catch { warn(); }
let current=groups()[0];
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify({effort:$('effort').value,dsModel:$('dsModel').value,dsEffort:$('dsEffort').value,remember:$('rememberKey').checked,model:validModel()?textModel():undefined, runs, additions, ref, custom:banks.custom, bank:$('bank').value})); }
  catch { warn(); }
}
function samples(s) { return [...s.examples, ...additions.filter(x => x.suite === s.id)]; }
function expected(x) { return ref[x.id] || x.expected; }
function result(x) { return runs[scoreId(model(),x.id)]?.[x.id]; }
function question(s) { return enhanced() && s.id==='spacing' ? reviewQuestion : s.question; }
function contextFields(x) {
  const {contextBefore='',contextAfter=''}=x.context || {};
  const fields={};
  if(contextBefore.trim()) fields.contextBefore=Array.from(contextBefore).slice(-48).join('');
  if(contextAfter.trim()) fields.contextAfter=Array.from(contextAfter).slice(0,48).join('');
  return fields;
}
function contextPair(){
  return seamInput().timed ? ['timed','timedContext'] : ['text','context'];
}
function changedByContext(x){
  const [before,after]=contextPair().map(mode=>seamScores(x,mode)?.choice);
  return before && after && before!==after;
}
function compareInputs(list,first,second){
  const common=list.filter(x=>seamScores(x,first)?.choice && seamScores(x,second)?.choice);
  if(!common.length) return '';
  const hit=(x,mode)=>seamScores(x,mode).choice===expected(x);
  const rate=mode=>percent(common.filter(x=>hit(x,mode)).length,common.length);
  const fixes=common.filter(x=>!hit(x,first) && hit(x,second)).length;
  const losses=common.filter(x=>hit(x,first) && !hit(x,second)).length;
  return '共同作答 '+common.length+' 题 · '+seamInputs[first].name+' '+rate(first)+' · '+seamInputs[second].name+' '+rate(second)+' · 改对 '+fixes+' · 改错 '+losses;
}
function seamSummary(list){
  const context=compareInputs(list,...contextPair());
  if(context) return context;
  if(seamInput().context) return '再测相同间隔设置下的无上下文版本，可比较改判。';
  return compareInputs(list,'text','timed') || '全部直接拼接可得 '+percent(list.filter(x=>expected(x)==='join').length,list.length)+' · 加入前后字幕后可对比成绩。';
}
function request(s, x) {
  if (engine) return {...audioJev.request(s,x,engine),audio:audioJev.origin(x)+' · WAV 16 kHz 单声道（省略音频数据）'};
  const state={...x.state};
  if(s.seam){
    state.left=Array.from(state.left).slice(-48).join('');
    state.right=Array.from(state.right).slice(0,48).join('');
    if(!seamInput().timed) delete state.gapMs;
    if(seamInput().context) Object.assign(state,contextFields(x));
  }
  if(enhanced() && s.id==='spacing'){
    state.joined=state.left+state.right;
    state.spaced=state.left+' '+state.right;
  }
  return {...(llm?{model:apiModel(),reasoning:{effort:effort()}}:{model:model()}),state,questions:{[s.key || s.id]:question(s)}};
}
function status(x) {
  const r = result(x);
  if (!r) return 'pending';
  if (r.error) return 'error';
  return r.choice === expected(x) ? 'ok' : 'wrong';
}
function accepted(x) {
  const r = result(x);
  return !!r?.choice && r.choice !== 'unsure' && Number.isFinite(r.confidence) && r.confidence >= Number($('cut').value)/100;
}
function stats(list) {
  const valid = list.filter(x => result(x)?.choice);
  const correct = valid.filter(x => status(x) === 'ok').length;
  const auto = list.filter(accepted);
  const hits = auto.filter(x => status(x) === 'ok').length;
  const times = valid.map(x => result(x).ms).sort((a,b) => a-b);
  return {...(llm?{cost:jevCostSummary(valid.map(result))}:{}),total:list.length, valid:valid.length, correct, wrong:valid.length-correct,
    errors:list.filter(x => status(x) === 'error').length,
    abstained:valid.filter(x => result(x).choice === 'unsure').length,
    reviewNeeded:valid.filter(x=>expected(x)==='unsure').length,
    reviewHits:valid.filter(x=>expected(x)==='unsure' && result(x).choice==='unsure').length,
    accuracy:percent(correct,valid.length), accepted:auto.length, falseAccepts:auto.length-hits,
    precision:percent(hits,auto.length), coverage:percent(auto.length,list.length),
    medianMs:times.length ? Math.round((times[Math.floor((times.length-1)/2)] + times[Math.floor(times.length/2)])/2) : null};
}
const filters = {all:'全部',pending:'待测',wrong:'误判',unsafe:'误采纳',review:'弃权',error:'失败'};
function match(x, key) {
  if (key === 'all') return true;
  if (key.startsWith('ref-')) return expected(x)===key.slice(4);
  if (key === 'contextChange') return changedByContext(x);
  if (key === 'falseKeep') return expected(x)==='reject' && result(x)?.choice==='keep';
  if (key === 'falseReject') return expected(x)==='keep' && result(x)?.choice==='reject';
  if (key === 'paired') return audioJev.has(x);
  if (key === 'missed') return expected(x)==='unsure' && status(x)==='wrong';
  if (key === 'different') return !!result(x)?.choice && !!baseline(x)?.choice && result(x).choice!==baseline(x).choice;
  if (key === 'pending' && !ready(x)) return false;
  if (key === 'review') return result(x)?.choice === 'unsure';
  if (key === 'unsafe') return accepted(x) && status(x) === 'wrong';
  return status(x) === key;
}
function notice(text, error=false) {
  $('message').textContent = text;
  $('message').classList.toggle('bad', error);
}
function summary() {
  $('reportLink').setAttribute('aria-disabled',String(running));
  $('bank').disabled=running;
  $('bank').querySelector('[value="custom"]').disabled=!banks.custom.length || !!engine;
  for(const option of $('bank').querySelectorAll('[value="hotwords"],[value="ocrProject"]')) option.disabled=!!engine;
  $('jsonCase').disabled=running || !!engine;
  $('jsonCase').title=engine?'请先切换到文本模型':'';
  const buttons = groups().map(s => {
    const v = stats(samples(s));
    const b = button('', () => {
      if (current === s) return;
      current = s; filter = 'all'; notice('按场景独立计分，模型切换后保留各自结果。'); render();
      if (matchMedia('(max-width:800px)').matches) $('title').scrollIntoView();
    }, '', running);
    b.setAttribute('aria-pressed', String(s === current));
    b.append(node('span', s.name), node('small', v.valid ? v.accuracy : v.total + ' 题'));
    return b;
  });
  const offset = $('groups').scrollLeft;
  $('groups').replaceChildren(...buttons);
  $('groups').scrollLeft = offset;
  const list = samples(current), available=list.filter(audioJev.has);
  const v = stats(list), pending = list.filter(x => ready(x) && status(x) === 'pending');
  const untested = available.filter(x=>status(x)==='pending');
  $('pairedRun').hidden = !!engine || running || !untested.length;
  $('pairedRun').textContent = '只测配音题 '+untested.length+' 道';
  $('audioInfo').hidden = !engine;
  $('lunaPair').hidden=!llm;
  $('dsModel').disabled=$('dsEffort').disabled=$('effort').disabled=$('opponent').disabled=running;
  for(const opt of $('opponent').options) opt.disabled=opt.value===model();
  if($('opponent').value===model()) $('opponent').value='decision-model';
  $('comparison').hidden= !compare();
  if (compare()) showPairing(list);
  $('seamTest').hidden=!!engine || !current.seam;
  $('seamMode').disabled=running;
  if(current.seam && !engine) $('seamScore').textContent=seamSummary(list);
  $('experiment').hidden=!!engine || current.id!=='spacing';
  $('variant').disabled=running;
  $('replay').disabled=running || !v.valid;
  $('recall').textContent='应复核命中 '+v.reviewHits+'/'+v.reviewNeeded+' · 误报 '+(v.abstained-v.reviewHits);
  $('measure').textContent=llm?'耗时':'置信度';
  $('judge').textContent=isDS()?'DeepSeek / 对照':llm?'Luna / 对照':engine?'音频 / 文本':bailian?'百炼 / Jev':compare()?'新版 / 原版':'Jev 判断';
  $('setup').closest('main').classList.toggle('bailian-mode',bailian);
  $('benchPage').classList.toggle('luna-mode',llm==='luna');
  $('benchPage').classList.toggle('deepseek-mode',isDS());
  $('setup').closest('main').classList.toggle('audio-mode',!!engine);
  for (const b of modes) {
    b.disabled=running || ((current.custom || ['hotwords','ocrProject'].includes($('bank').value)) && b.value.startsWith('Qwen-Audio-'));
    b.setAttribute('aria-pressed',String(b.value===(llm || (bailian?'bailian':engine))));
  }
  if(engine) {
    $('audioInfo').textContent=engine+' · 已配音 '+available.length+' / '+list.length+' 题。'+
      '通过 Hugging Face 公共 Space 发送音频和题目。点原文试听或添加录音，缺音频的题会跳过。';
  }
  $('total').textContent = groups().flatMap(samples).length + ' 题';
  $('title').textContent = current.name;
  $('progress').textContent = '有效回答 ' + v.valid + ' / ' + v.total;
  $('intro').textContent = current.id === 'spacing' ? '沿用 Editor 的判断指令。只看接缝两侧，选择加空格、直接拼接或交给人工复核。' : current.question.instructions;
  if(!engine && current.id==='spacing' && enhanced()) $('intro').textContent='同时比较两种拼接结果。两种写法都说得通、缺少排版约定或证据不足时，优先交给人工复核。新版独立计分。';
  if(current.seam) $('intro').textContent=current.id.endsWith('-adjacent')
    ? '原工程中接缝没有空白或标点的相邻字幕。假设已决定合并，选择直接拼接、加逗号或加空格。中英交界默认紧排，参考答案可改。'
    : '在原句的字词边界隐藏分隔符，再还原原文。三类各 6 题，单独计分。';
  if(current.key==='split') $('intro').textContent+=' 本组断点为手工示例。';
  if(current.key==='boundary') $('intro').textContent+=' 本组按工程字词时间筛选，每句只提一个断点。';
  if (llm) $('intro').textContent=(isDS()?apiModel():'GPT-6 Luna')+' · '+$('intro').textContent;
  if (bailian) $('intro').textContent='decision-model · '+$('intro').textContent;
  $('run').textContent = running ? '测试中…' : pending.length ? '运行剩余 ' + pending.length + ' 题' : '重新测试本组';
  if (engine) {
    $('intro').textContent=current.id==='spacing'?'听录音并查看两段字幕，判断接缝是否需要空格。':audioJev.request(current,list[0],engine).question.split('\n')[0].replace('Listen to audio_0. ','');
    if(!available.length) $('run').textContent='添加音频';
    else if(!pending.length && !running) $('run').textContent='重测配音题 '+available.length+' 道';
  }
  $('run').disabled = running;
  $('quick').hidden = running || !pending.length;
  $('quick').textContent = '先试 ' + Math.min(6,pending.length) + ' 题 →';
  $('stop').hidden = !running;
  $('retry').disabled = running || !list.some(x=>ready(x) && status(x)==='error');
  $('reset').disabled = running || !list.some(result);
  $('copyResults').disabled=running || !list.some(hasReport);
  $('export').disabled = running || !groups().flatMap(samples).some(hasReport);
  $('model').disabled = running;
  $('key').disabled = running || !online || bailian || llm || !!engine;
  $('openaiKey').disabled = running || llm!=='luna' || !canUseLuna;
  $('dsKey').disabled = running || !isDS() || !canUseLLM();
  $('costs').hidden=!llm;
  if(llm){
    $('costTotal').textContent=v.cost.total;
    $('costMean').textContent=v.cost.mean;
    $('costCoverage').textContent=v.valid?'有用量 '+v.cost.count+' / '+v.valid+' 题 · 仅最新成绩':'实测后按返回用量计算';
    $('tariff').href=isDS()?'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/':'https://developers.openai.com/api/docs/models/gpt-6-luna';
  }
  updateKeyTools();
  $('bailianKey').disabled = running || !bailian || !canUseBailian;
  $('add').disabled = running;
  $('add').hidden = !!current.custom;
  $('metrics').replaceChildren(...[
    ['严格准确率',v.accuracy,v.correct+' 正确 / '+v.valid+' 有效'],
    ['判断错误',v.wrong,'含错误弃权'],
    ['主动弃权',v.abstained,'含正确复核'],
    ['请求失败',v.errors,'不计入准确率'],
    ['耗时中位数', v.medianMs == null ? '—' : (v.medianMs/1000).toFixed(2)+' s','单题往返']
  ].map(([title,value,detail]) => {
    const el = node('div'); el.append(node('span',title),node('strong',value),node('small',detail)); return el;
  }));
  $('level').textContent = $('cut').value + '%';
  $('quality').textContent = '覆盖 ' + v.accepted + '/' + v.total + ' · 正确率 ' + v.precision + ' · 误采纳 ' + v.falseAccepts;
  const visibleFilters={...filters};
  if(llm) delete visibleFilters.unsafe;
  if(!engine && current.id==='spacing') visibleFilters.missed='漏复核';
  if(current.seam && !engine && list.some(changedByContext)) visibleFilters.contextChange='上下文改判';
  if(current.seam) for(const [choice,label] of Object.entries(current.labels)) visibleFilters['ref-'+choice]='参考·'+label;
  if(current.key==='termfilter') Object.assign(visibleFilters,{falseKeep:'误收',falseReject:'漏收',missed:'漏复核'});
  if(engine) visibleFilters.paired='有音频';
  if(compare()) visibleFilters.different='分歧';
  $('filters').replaceChildren(...Object.entries(visibleFilters).map(([key,text]) => {
    const b = button(text+' '+list.filter(x=>match(x,key)).length, () => { filter=key; render(); });
    b.setAttribute('aria-pressed',String(key===filter)); return b;
  }));
}
function displayId(s,x){
  return s.custom?'#'+String(s.examples.indexOf(x)+1).padStart(2,'0'):x.id.replace(s.id+'-','#');
}
function originLabel(x){
  const time=ms=>new Date(ms).toISOString().slice(11,23);
  const evidence=x.origin.evidence?' · '+x.origin.evidence:'';
  if(x.origin.candidate!=null) return 'OCR 候选 #'+x.origin.candidate+' · '+time(x.origin.startMs)+evidence;
  return '原字幕 #'+x.origin.cue+(x.origin.nextCue || (x.state.gapMs!=null && !x.origin.evidence)?'–'+(x.origin.nextCue ?? x.origin.cue+1):'')+' · '+time(x.origin.startMs)+' – '+time(x.origin.endMs)+evidence;
}
function row(x) {
  const r = result(x), st = status(x);
  const tr = node('div', null, 'cols row ' + st);
  const sample = button('', () => detail(x), 'sample');
  sample.append(node('small',displayId(current,x)));
  const fragments = node('span',null,'fragments');
  const inline=current.fields===pair || current.seam;
  const context=current.seam && seamInput().context ? contextFields(x) : null;
  if(context?.contextBefore) fragments.append(node('small','前一句　'+context.contextBefore,'neighbor'));
  for (const [i,[key,value]] of Object.entries(x.state).entries()) {
    if(current.seam && key==='gapMs') continue;
    if (i && inline) fragments.append(node('b','│','seam'));
    const part = node('span',typeof value==='string' ? value || '（空）' : JSON.stringify(value));
    if (!inline && (current.custom || Object.keys(x.state).length>1)) {
      part.prepend(node('small',(current.fields?.[key] || key)+' ',/^[ABC]$/.test(key)?'candidate':''));
    }
    fragments.append(part);
  }
  if (inline) fragments.classList.add('inline');
  if(context?.contextAfter) fragments.append(node('small','后一句　'+context.contextAfter,'neighbor'));
  if(current.seam) fragments.append(node('small','间隔 '+x.state.gapMs+' ms'+(!engine && !seamInput().timed?' · 仅本地显示':'')+(context && !Object.keys(context).length?' · 无相邻字幕':''),'origin'));
  if(current.seam && !engine && changedByContext(x)){
    const choices=contextPair().map(k=>label(current,seamScores(x,k).choice));
    fragments.append(node('small','加入上下文　'+choices.join(' → '),'seam-change'));
  }
  if(!Object.keys(x.state).length)fragments.textContent='{}';
  if(x.origin)fragments.append(node('small',originLabel(x),'origin'));
  if(engine || audioJev.has(x)) fragments.append(node('small',audioJev.has(x)?'♫ '+audioJev.origin(x):'＋ 添加音频','clip-tag'));
  sample.append(fragments);
  const prediction = r?.error ? '请求失败' : r ? (st==='ok'?'✓ ':'✕ ')+label(current,r.choice) : '待测';
  const answer=node('span',!ready(x)&&!r?'未配音':prediction,'prediction');
  if(compare()){
    const text=baseline(x);
    answer.append(node('small',(llm?'对照 ':engine?'文本 ':bailian?'Jev ':'原版 ')+(text?.choice?label(current,text.choice):text?.error?'失败':'待测'),'pair-result'));
    if (engine && r?.source && r.source!==audioJev.origin(x)) answer.append(node('small','上次 · '+r.source,'pair-result'));
  }
  tr.append(sample,node('span',label(current,expected(x)),'reference'),answer,
    node('span',llm && r?.choice ? (r.ms/1000).toFixed(2)+' s' : Number.isFinite(r?.confidence) ? percent(r.confidence,1) : '—','confidence'),
    button(r?'详情':!ready(x)?'配音':'单测',()=>r||!ready(x)?detail(x):confirmRun([x]), 'single', running && !r));
  return tr;
}
function simulate(x) {
  const r=result(x);
  if (!r?.choice) return null;
  const rule=r.choice==='unsure'?null:spacingRule(x.state);
  return {choice:rule?.[0]??r.choice,reason:rule?.[1]??null};
}
$('replay').onclick=()=>{
  const list=samples(current).filter(x=>result(x)?.choice);
  const changes=list.filter(x=>simulate(x).choice!==result(x).choice);
  const v=stats(list);
  const correct=list.filter(x=>simulate(x).choice===expected(x)).length;
  const hits=list.filter(x=>expected(x)==='unsure' && simulate(x).choice==='unsure').length;
  const fixes=changes.filter(x=>simulate(x).choice===expected(x)).length;
  const regressions=changes.filter(x=>result(x).choice===expected(x)).length;
  const body=[
    node('p','严格准确率　'+percent(v.correct,v.valid)+' → '+percent(correct,v.valid)+'　 ·　复核命中 '+v.reviewHits+' → '+hits+' / '+v.reviewNeeded,'feedback'),
    node('p','共 '+v.valid+' 题，改判 '+changes.length+' 题，改对 '+fixes+' 题，改错 '+regressions+' 题。'),
    node('p','只在本机模拟拼写、标点与跨文字排版规则，保留模型主动复核。不会修改成绩。规则参考了这批题的错误，请另用新题验证。')
  ];
  for (const x of changes){
    const r=simulate(x);
    const item=node('div',x.id+'　'+x.state.left+' │ '+x.state.right,'replay-item');
    item.append(node('small',label(current,result(x).choice)+' → '+label(current,r.choice)+'　·　'+r.reason+'　·　参考答案 '+label(current,expected(x))));
    body.push(item);
  }
  modal('本地规则回放',body,[button('关闭回放',closeModal)]);
};
function render() {
  summary();
  const rows = samples(current).filter(x=>match(x,filter)).map(row);
  if (!rows.length) {
    const empty = node('p','没有符合筛选条件的题目。','empty');
    empty.append(button('查看全部',()=>{filter='all';render();})); rows.push(empty);
  }
  $('rows').replaceChildren(...rows);
}
function hasReport(x){
  return !engine && x.id.startsWith('sep-') ? Object.values(byInput(x)).some(Boolean) : !!result(x);
}
function reportText(){
  const s=current, list=samples(s), done=list.filter(hasReport);
  const seam=s.seam && !engine;
  const lines=['MAW Jev 评测 · '+$('bank').selectedOptions[0].text+' · '+s.name,
    model()+' · 本组共 '+list.length+' 题 · 已测 '+done.length+' 题'];
  if(llm) lines.push('思考级别 '+effort()+' · '+$('comparison').textContent);
  if(s.id==='spacing' && !engine) lines.push($('variant').selectedOptions[0].text);
  const modes=seam ? Object.keys(seamInputs).filter(k=>done.some(x=>seamScores(x,k))) : ['current'];
  const scores=(x,k)=>seam?seamScores(x,k):result(x);
  const name=k=>seam?seamInputs[k].name:'判断';
  for(const k of modes){
    const valid=done.filter(x=>scores(x,k)?.choice);
    const right=valid.filter(x=>scores(x,k).choice===expected(x)).length;
    const errors=done.filter(x=>scores(x,k)?.error).length;
    if(llm){
      const c=jevCostSummary(valid.map(x=>scores(x,k)));
      lines.push(name(k)+' · 预估合计 '+c.total+' · 平均每题 '+c.mean+' · 有用量 '+c.count+'/'+valid.length);
    }
    lines.push(name(k)+' · 正确 '+right+'/'+valid.length+' · 准确率 '+percent(right,valid.length)+' · 失败 '+errors);
  }
  if(seam){
    for(const pair of [['text','context'],['timed','timedContext'],['text','timed']]){
      const comparison=compareInputs(done,...pair);
      if(comparison) lines.push(comparison);
    }
  }
  const cell=value=>String(value).replace(/[\r\n\t]+/g,' ');
  const row=values=>lines.push(values.map(cell).join('\t'));
  const prediction=r=>!r?'—':r.error?'请求失败':label(s,r.choice)+
    (Number.isFinite(r.confidence)?' '+percent(r.confidence,1):'')+' · '+r.ms+' ms'+(r.bill?' · '+jevMoney(r.bill):'');
  lines.push('');
  const showContext=seam && modes.some(k=>seamInputs[k].context);
  row(['题号','输入',...(showContext?['前一句','后一句']:[]),'参考答案',...modes.map(name)]);
  for(const x of done){
    const input=seam?x.state.left+' │ '+x.state.right+' ('+x.state.gapMs+' ms)':JSON.stringify(request(s,x).state ?? x.state);
    const context=showContext ? contextFields(x) : null;
    row([displayId(s,x),input,...(context?[context.contextBefore||'—',context.contextAfter||'—']:[]),
      label(s,expected(x)),...modes.map(k=>prediction(scores(x,k)))]);
  }
  return lines.join('\n');
}
$('copyResults').onclick=()=>copyText(reportText(), '本组成绩和已测题目',()=>notice('已复制本组成绩和已测题目，包含片段文字。'));
async function copyText(text,caption,onSuccess){
  try {
    await navigator.clipboard.writeText(text);
    onSuccess();
  } catch {
    const area=node('textarea');
    area.readOnly=true;area.rows=12;area.value=text;
    modal('复制结果',[node('p','浏览器未允许自动复制。可直接按 Ctrl+C 或 ⌘C。'),field(caption,area)],
      [button('关闭',closeModal)]);
    area.focus();area.select();
  }
}
function download(name,obj) {
  const a=node('a');
  a.download=name+'.json';
  a.href=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));
  a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
function modal(title,body,actions) {
  $('heading').textContent=title;
  $('content').replaceChildren(...body);
  $('actions').replaceChildren(...actions);
  if (!$('modal').open) $('modal').showModal();
  $('content').scrollTop=0;
}
const closeModal = ()=>$('modal').close();
$('modal').addEventListener('close',()=>{for(const audio of $('content').querySelectorAll('audio'))audio.pause();});
$('close').onclick=closeModal;
function preview(x) { return node('pre',JSON.stringify(request(current,x), null,2)); }
function selectReference(initial) {
  const select = node('select');
  for (const [key,name] of Object.entries(current.labels)) select.add(new Option(name,key));
  select.value=initial; return select;
}
function field(caption,input) {
  const el=node('label',caption); el.append(input); return el;
}
function detail(x) {
  const s=current, r=result(x), sel=selectReference(expected(x));
  const feedback = r?.error || (r ? model()+' 判断为「'+label(s,r.choice)+'」 · '+r.ms+' ms · '+(r.confidence == null?'无置信度':percent(r.confidence,1)) : '尚未请求');
  const body=[node('p',feedback,'feedback'),node('p','原参考「'+label(s,x.expected)+'」 · '+x.reason),field('评分用答案',sel)];
  if(llm && r?.choice){
    const bill=r.bill;
    const tier={'peak':'高峰','off-peak':'空闲',standard:'标准'};
    body.push(node('p',bill?'预估 '+jevMoney(bill)+' · '+tier[bill.tier]+'价 · 输入 '+bill.input+
      '（命中 '+bill.cached+(isDS()?'':'，写入 '+bill.writes)+'） · 输出 '+bill.output+' tokens':'本题没有用量记录，未计入均价。'));
  }
  if(x.origin)body.push(node('p',originLabel(x)));
  if(!s.custom && s.key && r?.choice){
    const {text,left,right}=x.state, selected=x.state[r.choice];
    let effect;
    if(s.key==='split')effect=selected?.replace('｜','\n') || text;
    if(s.key==='emphasis')effect=selected ? text.replace(selected,()=> '**'+selected+'**') : text;
    if(s.key==='emoji')effect=(r.choice==='none'?'':label(s,r.choice).split(' ')[0]+' ')+text;
    if(s.seam) effect=left+({join:'',space:' ',comma:'，'})[r.choice]+right;
    if(s.key==='boundary' && r.choice!=='unsure')effect=left+(r.choice==='split'?'\n':'')+right;
    if(s.key==='merge')effect=left+(r.choice==='join'?'':'\n')+right;
    if(effect)body.push(node('h3',s.key==='merge'?'断点预览（仅展示分合）':'判断效果'),node('p',effect,'joined'));
  }
  if(compare() && baseline(x)?.choice){
    const title=llm?opponent():engine||bailian?textModel():'原版';
    body.push(node('p',title+' · '+label(s,baseline(x).choice)+' · '+(baseline(x).confidence==null?'无置信度':percent(baseline(x).confidence,1))));
  }
  sel.disabled=running;
  sel.onchange=()=>{ref[x.id]=sel.value;save();render();};
  if(s.id==='spacing') {
    const join = r?.choice==='space' && !/\s$/u.test(x.state.left) && !/^\s/u.test(x.state.right);
    if (['join','space'].includes(r?.choice)) body.push(node('p','拼接预览　'+x.state.left+(join?' ':'')+x.state.right,'joined'));
  }
  if(engine || audioJev.has(x)) {
    if (engine && r?.source) body.push(node('p','上次实测使用'+r.source+'。'+(r.probabilities?Object.entries(r.probabilities).map(([k,v])=>label(s,k)+' '+percent(v,1)).join('　'):'')));
    body.push(node('h3',audioJev.origin(x)+(audioJev.has(x)?' · 发送前请核对内容':'')));
    if(audioJev.has(x)) body.push(audioJev.player(x));
    if (engine && online) {
      const upload=node('input');upload.type='file';upload.accept='audio/*';upload.disabled=running;
      const note=node('p','最长 30 秒、12 MB。录音仅在当前页面保留，替换会清除本题两种音频模型的成绩。');
      const refresh=()=>{
        for (const b of modes) if(b.value.startsWith('Qwen-Audio-') && runs[b.value]) delete runs[b.value][x.id];
        save();render();detail(x);
      };
      upload.onchange=async()=>{
        const f=upload.files[0];
        if(!f)return;
        upload.disabled=true;
        try {
          await audioJev.attach(x,f,()=>upload.isConnected && $('modal').open);
          refresh();
        } catch(e) {note.textContent=e.message;upload.disabled=false;}
      };
      body.push(field('选择本题对应的音频',upload),note);
      if (audioJev.custom(x)) body.push(button('移除录音并清除本题音频成绩',()=>{audioJev.remove(x);refresh();},'',running));
    }
  }
  body.push(node('h3',engine?'音频请求预览':'实际请求体'),preview(x));
  const signal = () => download(x.id+'-signal',{kind:'jev-signal',version:'0.1.1',mode:'choice',model:model(),
    instructions:question(s).instructions,criteria:Object.entries(question(s).criteria).map(([label,description])=>({label,description})),
    state_format:'json',state:JSON.stringify(request(s,x).state,null,2)});
  if(!engine)body.push(button('用这道题的 JSON 出新题',()=>jsonCase(s,x),'',running));
  if (s.custom || additions.includes(x)) {
    body.push(button('删除自定义题',()=>modal('删除这道题？',
      [node('p','将删除本题及其在所有模型下的成绩，其他题目不受影响。')],
      [button('取消',()=>detail(x)),button('确认删除',()=>{
        if(s.custom){
          s.examples=s.examples.filter(item=>item!==x);
          if(!s.examples.length){
            banks.custom=banks.custom.filter(group=>group!==s);
            if(!banks.custom.length)$('bank').value=project?'project':'base';
            current=groups()[0];filter='all';
          }
        }else additions=additions.filter(item=>item!==x);
        delete ref[x.id];audioJev.remove(x);
        for (const scores of Object.values(runs)) delete scores[x.id];
        save();closeModal();render();
      },'primary')]),'',running));
  }
  modal(s.name+' · '+(s.custom?displayId(s,x):x.id),body,[...(engine||bailian||llm?[]:[button('导出 Signal',signal)]),
    ...(s.custom?[]:[button('复制为新题',()=>addCase(x), '',running)]),
    button(r?'重新测试':'测试这一题',()=>confirmRun([x]),'primary',running || !ready(x))]);
}
function parseCase(text) {
  let data;
  try {
    data=JSON.parse(text, (key,value)=>{
      if(/^(?:api[_-]?key|authorization|password|access[_-]?token|secret|__proto__)$/i.test(key)
          || typeof value==='string' && /^(?:Bearer\s+\S+|sk-[\w-]{16,})/i.test(value.trim())) {
        throw Error('请移除密钥、认证或保留字段。');
      }
      if(typeof value==='number' && !Number.isFinite(value)) throw Error('数字超出范围。');
      return value;
    });
  } catch(e) {
    if(e instanceof SyntaxError) throw Error('JSON 格式有误，请检查引号、括号和逗号。');
    throw e;
  }
  const obj=x=>x!==null && typeof x==='object' && !Array.isArray(x);
  if(!obj(data) || !obj(data.state) || !obj(data.questions)) throw Error('需要 state 和 questions 两个对象。');
  if(Object.keys(data).some(k=>!['model','state','questions'].includes(k))) throw Error('顶层只支持 state、questions 和可选的 model。参考答案请在下方选择。');
  if(new TextEncoder().encode(JSON.stringify(data)).length>15000) throw Error('单题 JSON 请勿超过 15 KB。');
  const keys=Object.keys(data.questions);
  if(keys.length!==1 || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(keys[0])) throw Error('每次请填写一个问题，名称以英文字母开头，可含字母、数字、下划线或短横线，最多 64 位。');
  const key=keys[0], q=data.questions[key];
  if(!obj(q) || Object.keys(q).length!==3 || q.type!=='choice' ||
      typeof q.instructions!=='string' || !q.instructions.trim() || !obj(q.criteria)) throw Error('问题需包含 type 为 choice、非空 instructions 和 criteria 对象。');
  const entries=Object.entries(q.criteria);
  if(entries.length<2 || entries.length>16 || entries.some(([k,v])=>!k.trim() || typeof v!=='string' || !v.trim()))
    throw Error('criteria 需要 2–16 个非空选项，每项描述都应为文字。');
  return {state:data.state,key,question:q};
}
function jsonCase(s,x) {
  const sample=x ? {state:request(s,x).state,questions:{[s.key || s.id]:question(s)}} : {
    state:banks.edit[0].examples[0].state,
    questions:{split:{type:'choice',instructions:'选择语义最自然、阅读节奏最好的断句方案。',criteria:banks.edit[0].question.criteria}}
  };
  const editor=node('textarea'), sel=node('select'), msg=node('p'), bar=node('div',null,'jsonTools');
  editor.id='jsonEditor';editor.spellcheck=false;editor.autocomplete='off';
  editor.value=JSON.stringify(sample,null,2);
  msg.id='jsonStatus';msg.setAttribute('role','status');
  sel.id='jsonReference';
  const issue=message=>{msg.textContent=message;msg.className='bad';};
  const submit=button('添加并预览',()=>{
    const data=validate();
    if(!data || !sel.value) return;
    const {key,question:q,state}=data;
    const signature=JSON.stringify(q);
    let group=banks.custom.find(g=>g.key===key && JSON.stringify(g.question)===signature);
    if(!group){
      let number=1;
      while(banks.custom.some(g=>g.name===(number===1?key:key+' · '+number))) number++;
      group={id:'json-'+crypto.randomUUID(),name:key+(number>1?' · '+number:''),key,question:q,
        labels:Object.fromEntries(Object.entries(q.criteria).map(([k,v])=>[k,k+' · '+v])),examples:[],custom:true};
      banks.custom.push(group);
    }
    const item={id:group.id+'-'+crypto.randomUUID(),expected:sel.value,reason:'自定义参考答案',state};
    group.examples.push(item);
    $('bank').value='custom';
    current=group;filter='all';save();render();detail(item);
  },'primary');
  function validate(){
    const before=sel.value;
    sel.replaceChildren(new Option('选择参考答案',''));
    try {
      const data=parseCase(editor.value);
      for(const [k,v] of Object.entries(data.question.criteria))sel.add(new Option(k+' · '+v,k));
      if(Object.hasOwn(data.question.criteria,before))sel.value=before;
      sel.disabled=false;
      submit.disabled=!sel.value;
      msg.textContent=data.key+' · '+(sel.length-1)+' 个选项 · 使用页面所选文本模型。添加仅保存在当前浏览器，确认后才发送。';
      msg.className='';
      return data;
    } catch(e) {
      sel.disabled=submit.disabled=true;
      issue(e.message);
    }
  }
  editor.oninput=()=>{sel.value='';validate();};
  sel.onchange=validate;
  const file=node('input');file.type='file';file.accept='.json,application/json';file.hidden=true;
  file.onchange=async()=>{
    const chosen=file.files[0];
    if(!chosen)return;
    try {
      if(chosen.size>65536)throw Error('文件太大，请将单题 JSON 精简至 15 KB 以内。');
      const text=await chosen.text();
      if(!editor.isConnected)return;
      editor.value=text;editor.oninput();
    } catch(e){issue(e.message);}
    finally{file.value='';}
  };
  bar.append(button('打开 JSON 文件',()=>file.click()),file,button('格式化',()=>{
    if(validate())editor.value=JSON.stringify(JSON.parse(editor.value),null,2);
  }),button('下载 JSON',()=>{
    const data=validate();
    if(data) download(data.key,{state:data.state,questions:{[data.key]:data.question}});
  }));
  modal('自定义 JSON',[bar,field('请求内容 · state + questions',editor),field('评分用答案（仅本地）',sel),msg],
    [button('取消',closeModal),submit]);
  validate();
  if(x && Object.hasOwn(s.labels,expected(x))){sel.value=expected(x);validate();}
  editor.focus();
  editor.setSelectionRange(0,editor.value.length,'backward');
  editor.scrollTop=0;
}
function addCase(source) {
  const s=current, fields = Object.keys(s.fields).map(k=>{
    const el = node('textarea'); el.rows=2;el.maxLength=400;el.value=source?.state[k] ?? '';return [k,el];
  });
  const neighbors=s.seam ? ['contextBefore','contextAfter'].map(key=>{
    const el=node('textarea');el.rows=2;el.maxLength=400;el.value=source?.context?.[key] ?? '';return [key,el];
  }) : [];
  const sel = selectReference(source ? expected(source) : Object.keys(s.labels)[0]);
  const msg=node('p','仅填可发送的样例。自定义题及成绩会保存在当前浏览器并随报告导出。');
  const add=()=>{
    const state = Object.fromEntries(fields.map(([k,el])=>[k,el.value]));
    if (fields.some(([k,el])=>!el.value.trim() && !(s.id==='punct' && k==='next'))) {msg.textContent='请填写所有片段。';return;}
    if(s.seam && (/\s$/u.test(state.left) || /^\s/u.test(state.right))){
      msg.textContent='已有空白时 Editor 直接保留，请换一个接缝。';return;
    }
    if (s.id==='spacing' || s.seam) {
      state.left=Array.from(state.left).slice(-48).join('');
      state.right=Array.from(state.right).slice(0,48).join('');
    }
    if(s.key==='termspan' && (!state.source.includes(state.word) || state.source===state.word)){
      msg.textContent='请从原文中连续截取更短的片段。';return;
    }
    if(s.key==='termfilter'){
      if(!/^[1-9]\d{0,7}$/.test(state.hits)){msg.textContent='命中次数请填写正整数。';return;}
      state.hits=Number(state.hits);
    }
    if(s.seam || s.key==='merge' || s.key==='boundary'){
      if(!/^-?\d{1,8}$/.test(state.gapMs)){msg.textContent='间隔请填写整数毫秒。';return;}
      state.gapMs=Number(state.gapMs);
    }
    if(s.key==='split' && [state.A,state.B,state.C].some(v=>v.split('｜').length!==2 || v.replace('｜','')!==state.text || v.startsWith('｜') || v.endsWith('｜'))){
      msg.textContent='每个方案需在原句中插入一个全角竖线「｜」，保留其他文字。';return;
    }
    if(s.key==='emphasis' && [state.A,state.B,state.C].some(v=>!state.text.includes(v))){
      msg.textContent='三个候选词都应来自原句。';return;
    }
    const x={suite:s.id,state,expected:sel.value,reason:'自定义参考答案',id:s.id+'-user-'+Date.now()};
    if(s.seam) x.context=Object.fromEntries(neighbors.map(([k,el])=>[k,el.value]));
    additions.push(x);save();filter='all';render();detail(x);
  };
  modal('添加样例 · '+s.name,[...fields.map(([k,el])=>field(s.fields[k],el)),
    ...neighbors.map(([key,el])=>field((key==='contextBefore'?'前一句':'后一句')+'（可选）',el)),field('参考答案',sel),msg],
    [button('取消',closeModal),button('添加并预览',add,'primary')]);
}
function confirmRun(list) {
  if (!list.length || running) return;
  if (!online) {
    modal('从本机启动实测',[node('p','双击工具目录中的 start.cmd，或运行以下命令。各文本服务分别使用自己的密钥。'),
      node('pre','python tools/jev-eval/serve.py'),node('p','离线预览与本机服务的浏览器存储相互独立。')],[button('知道了',closeModal)]); return;
  }
  if ((bailian && !canUseBailian) || (llm && !canUseLLM())) {
    closeModal();notice('本机服务版本较旧，请关闭原服务后重新运行新版 start.cmd。',true);return;
  }
  if (!engine && !bailian && !llm && !validModel()) {closeModal();notice('请填写有效的 Jev 模型 ID。',true);$('model').focus();return;}
  const keyInput=activeKey();
  const reuse=!engine && !keyInput.value.trim() && remembered.has(provider());
  if (!engine && !reuse && !/^[!-~]{1,1024}$/.test(keyInput.value.trim())) {
    closeModal();notice('请先粘贴'+providerName()+' API Key。',true);keyInput.focus();return;
  }
  const choice = node('select');
  list.forEach((x,i)=>choice.add(new Option(displayId(current,x)+'　'+JSON.stringify(Object.values(x.state)[0]??{}).slice(0,28),i)));
  const json=preview(list[0]);
  const player=node('div');
  const showItem=()=>{
    const x=list[choice.selectedIndex];
    json.textContent=preview(x).textContent;
    if(engine)player.replaceChildren(audioJev.player(x));
  };
  choice.onchange=showItem;
  showItem();
  const body=[node('p','最多 '+list.length+' 次请求 · '+model()+' · 可能计费','feedback'),
    node('p','通过本机服务将所选文本和指令发到 '+(isDS()?'DeepSeek（api.deepseek.com）':llm?'OpenAI（api.openai.com）':bailian?'阿里云百炼':'api.typesafe.ai')+'。不发送音频或参考答案。每题独立请求，重测会替换该题成绩。遇到错误即暂停。')];
  if(engine){
    const own=list.filter(audioJev.custom).length;
    body.splice(0,body.length,
      node('p',model()+' · '+list.length+' 道题，每题上传一次并请求一次判断','feedback'),
      node('p','将向 Hugging Face 的 FunAudioLLM/qwen-audio-jev 公共 Space 发送 '+own+' 段自选录音、'+(list.length-own)+' 段合成语音，以及对应的字幕、问题和选项。请勿上传私密内容。不会发送 TypeSafe 密钥或参考答案。重测会替换原成绩。'));
  }
  if(reuse) body.push(node('p','使用本机保存的 '+providerName()+' 密钥。'));
  else if(!engine && keySession && $('rememberKey').checked) body.push(node('p','首次成功后用当前 Windows 账户加密保存本次密钥，覆盖此服务的旧密钥。'));
  if(!engine && current.id==='spacing')body.push(node('p','空格判断指令 · '+$('variant').selectedOptions[0].text));
  if(list.length>1)body.push(field('逐题预览请求',choice));
  if(engine)body.push(player);
  modal('确认测试 · '+current.name,[...body,json],[button('取消',closeModal),button('确认发送 '+list.length+' 题',()=>{closeModal();run(list);},'primary')]);
}
async function run(list) {
  const s=current, id=runId(s);
  let key=engine?'':activeKey().value.trim(), saveFailed=false;
  const scores=runs[id] ||= {};
  running=true;stop=false;filter='all';render();
  let count=0;
  try {
    for(const x of list) {
      if(stop)break;
      notice('正在测试 '+x.id+'　'+(count+1)+' / '+list.length);
      const start=performance.now();
      const headers={'Content-Type':'application/json'};
      const payload=request(s,x);
      if(engine)payload.audio=await audioJev.encode(x);
      else {
        if(key) headers.Authorization='Bearer '+key;
        if(keySession && (!key || ($('rememberKey').checked && count===0))){
          headers['X-Jev-Session']=keySession;
          headers['X-Jev-Key']=key?'remember':'use';
        }
      }
      if(bailian) headers['X-Bailian-Region']='beijing';
      const response=await fetch(engine?'/api/audio-jev':llm?'/api/'+llm:bailian?'/api/bailian':'/api/systemone',{method:'POST',redirect:'error',
        headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(engine||llm?210000:35000)});
      const error={401:'密钥无效',403:'无访问权限',429:'达到频率或额度限制',502:'响应格式异常',503:'服务暂时不可用'};
      if (isDS()) Object.assign(error,{400:'请核对题目和思考级别',401:'请检查 DeepSeek 密钥',402:'DeepSeek 余额不足',422:'DeepSeek 请求参数无效',502:'DeepSeek 未返回有效选项'});
      else if (llm) Object.assign(error,{400:'请核对题目和思考级别',401:'请检查 OpenAI 密钥',403:'无权调用 GPT-6 Luna',404:'当前项目无法访问 GPT-6 Luna',502:'Luna 未返回有效选项'});
      if (bailian) Object.assign(error,{400:'百炼请求无效，请核对题目',401:'请检查百炼密钥',403:'请检查决策模型调用权限',404:'未找到决策模型'});
      if (engine) Object.assign(error,{401:'公共 Space 要求登录',403:'公共 Space 拒绝访问',429:'公共 Space 限流',502:'Space 响应异常',503:'公共 Space 忙碌、网络不可用或配额已用完'});
      if(response.status===409 && !engine && !key) throw Error('本机密钥不可用，请重新输入');
      if (!response.ok) throw new Error(error[response.status] || '请求失败 HTTP '+response.status);
      const answer=await response.json();
      if (!Object.hasOwn(s.labels,answer.choice)) throw new Error('响应选项无效');
      if(!engine && answer.remembered===true){
        remembered.add(provider());activeKey().value='';key='';
      }
      if(answer.remembered===false) saveFailed=true;
      scores[x.id]={...(llm && answer.bill?{bill:answer.bill}:{}),...(engine?{source:audioJev.origin(x),probabilities:answer.probabilities}:{}),choice:answer.choice,confidence:Number.isFinite(answer.confidence)?answer.confidence:null,
        ms:Math.round(performance.now()-start),at:new Date().toISOString()};
      count++;save(); render();
    }
    notice((stop?'已停止，':'本次完成，')+'已收到 '+count+' 道有效回答。'+(saveFailed?'本机密钥保存失败，本次仍可继续使用。':''),saveFailed);
  } catch (e) {
    const message = e.name === 'Error' ? e.message : '本机服务不可用、超时或响应异常';
    const failed=list[count];
    if (failed) scores[failed.id]={error:message,...(engine?{source:audioJev.origin(failed)}:{})};
    notice((failed?.id || '')+' · '+message+'，已暂停。请检查服务后重试失败项。',true);
  } finally {
    running=false;save();render();
  }
}
for (const b of modes) b.onclick=()=>{
  if (running) return;
  bailian=b.value==='bailian';
  llm=['deepseek','luna'].includes(b.value)?b.value:'';
  engine=bailian||llm?'':b.value;
  filter='all';
  notice(llm?(online && !canUseLLM()?'请关闭旧版服务，重新运行新版 start.cmd。':isDS()?'逐题请求 DeepSeek，按北京时间高峰或空闲价估算。':'逐题请求 OpenAI，按 Luna 标准价估算。'):bailian?(online && !canUseBailian?'请关闭旧版服务，重新运行新版 start.cmd。':'逐题请求百炼，可能计费。使用独立密钥，不读取 MAW 配置。'):engine?'公共演示无需密钥。仅发送确认过的内容。':'逐题请求 TypeSafe，可能计费。参考答案与理由仅用于本机评测。');
  render();
};
$('seamMode').onchange=()=>{
  filter='all';notice(seamInput().context?'将额外发送前后各一条字幕，每条最多 48 字。缺少的一侧会省略。':'各组输入分别计分。接缝两侧各最多发送 48 字。');render();
};
$('variant').onchange=()=>{
  filter='all';notice('原版和新版分别计分。切换指令不会发送请求。');render();
};
$('pairedRun').onclick=()=>confirmRun(pending().filter(audioJev.has));
const pending = () => samples(current).filter(x=>ready(x)&&status(x)==='pending');
$('quick').onclick=()=>confirmRun(pending().slice(0,6));
$('run').onclick=()=>{
  const list=samples(current).filter(ready);
  if(!list.length)return detail(samples(current)[0]);
  confirmRun(pending().length ? pending() : list);
};
$('stop').onclick=()=>{stop=true;notice('收到当前请求的回答后停止。');};
$('retry').onclick=()=>confirmRun(samples(current).filter(x=>ready(x)&&status(x)==='error'));
$('bank').onchange=()=>{
  current=groups()[0];filter='all';$('groups').scrollLeft=0;save();
  const tips={project:'工程字幕节选。断点由本地规则提议，参考答案可修改。',ocrProject:'来自本地 OCR 缓存。仅发送题目文字和相关统计，不发送图片。',hotwords:'合成样例。初筛可单独查看误收、漏收和漏复核。'};
  notice(tips[$('bank').value] || '题库独立计分，导出范围为当前题库。');
  render();
};
$('jsonCase').onclick=()=>jsonCase();
$('add').onclick=()=>addCase();
$('dsModel').onchange=$('dsEffort').onchange=$('effort').onchange=()=>{filter='all';save();render();notice('已切换至 '+model()+'，仅显示此档成绩。');};
$('opponent').onchange=()=>{filter='all';render();};
$('rememberKey').onchange=save;
$('model').onchange=()=>{filter='all';render();};
$('cut').oninput=()=>{render();};
$('reset').onclick=()=>{
  modal('清空本组结果？',[node('p','只清空 '+model()+(!engine && current.id==='spacing'?'（'+$('variant').selectedOptions[0].text+'）':'')+' 在「'+current.name+'」的成绩，保留所有样例与参考答案。')],
    [button('取消',closeModal),button('确认清空',()=>{for(const x of samples(current)) delete runs[runId(current)][x.id];save();filter='all';closeModal();render();notice('已清空本组成绩。');},'primary')]);
};
$('export').onclick=()=>download('jev-'+model()+'-'+Date.now(),{
  version:3,spacingPrompt:engine?'audio':enhanced()?'review-v1':'base',...(bailian?{source:'bailian',textModel:textModel()}:{}),...(engine?{textModel:textModel(),source:'FunAudioLLM/qwen-audio-jev'}:{}),generatedAt:new Date().toISOString(),model:llm?apiModel():model(),threshold:llm?null:Number($('cut').value)/100,
  ...(llm?{source:provider(),reasoning:{effort:effort()},textModel:opponent()}:{}),
  bank:$('bank').selectedOptions[0].text,
  suites:groups().map(s=>({id:s.id,key:s.key||s.id,name:s.name,summary:stats(samples(s)),question:question(s),...(engine||bailian||llm||(enhanced()&&s.id==='spacing')?{paired:paired(samples(s))}:{}),
    cases:samples(s).map(x=>({...x,...(engine||bailian||llm||(enhanced()&&s.id==='spacing')?{textPrediction:baseline(x)||null}:{}),
      ...(s.seam && !engine?{input:request(s,x).state,byInput:byInput(x)}:{}),
      ...(engine?{audioQuestion:audioJev.request(s,x,engine).question}:{}),
      ...(!engine && s.id==='spacing'?{ruleReplay:simulate(x),input:request(s,x).state}:{}),reference:expected(x),prediction:result(x)||null,status:status(x),accepted:accepted(x)}))}))
});
$('local').hidden=online;
if(online && !canUseBailian)notice('请关闭旧版服务，重新运行新版 start.cmd。',true);
if(!online)$('dsKey').placeholder=$('key').placeholder=$('bailianKey').placeholder=$('openaiKey').placeholder='请通过 start.cmd 启动';
render();
initJevReport({$,node,button,banks,runs,samples,expected,label,percent,seamInputs,copyText,displayId,isBusy:()=>running});
})();
