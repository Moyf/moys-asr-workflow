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
let engine = '', bailian = true;
const canUseBailian = online && document.documentElement.dataset.bailian === 'true';
const enhanced = () => !engine && $('variant').value === 'review';
const variantId = (name, spacing) => enhanced() && spacing ? name + ':spacing-review-v1' : name;
const runId = s => variantId(model(), s.id === 'spacing');
const baselineId = x => variantId(textModel(), bailian && x.id.startsWith('spacing-'));
const baseline = x => runs[baselineId(x)]?.[x.id];
const compare = () => engine || bailian || (enhanced() && current.id==='spacing');
function bailianHost() {
  const region=$('region').value;
  const zone=region==='beijing'?'cn-beijing':'ap-southeast-1';
  const workspace=$('workspace').value.trim() || (region==='beijing'?'trial':'');
  if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspace) || workspace.startsWith('sk-')) return '';
  return workspace+'.'+zone+'.maas.aliyuncs.com';
}
const textModel = () => $('model').value.trim();
const model = () => engine || (bailian?'decision-model':textModel());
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
  const left=engine||bailian?textModel():'原版';
  const right=engine?'音频':bailian?'百炼':'新版';
  $('comparison').textContent = v.total
    ? '共同作答 '+v.total+' 题　/　'+left+' · '+percent(v.textCorrect,v.total)+'　/　'+right+' · '+percent(v.audioCorrect??v.candidateCorrect,v.total)+'　/　分歧 '+v.disagree+' 题'
    : '暂无共同成绩。'+(engine?'先在「Jev · 文本」测配音题。':bailian?'可与「Jev · 文本」相同指令下的成绩对比。':'可与当前模型原版成绩对比。');
  if(bailian && enhanced() && current.id==='spacing'){
    const both=list.filter(x=>result(x)?.choice && runs[model()]?.[x.id]?.choice);
    if(both.length) $('comparison').textContent+='　百炼原版 → 新版（'+both.length+' 题） '+percent(both.filter(x=>runs[model()][x.id].choice===expected(x)).length,both.length)+' → '+percent(both.filter(x=>status(x)==='ok').length,both.length);
  }
}
const validModel = () => /^jev-[a-zA-Z0-9._-]{1,80}$/.test(textModel());
let current = suites[0], filter = 'all', running = false, stop = false;
let runs = {}, additions = [], ref = {};
function warn() {
  $('storage').hidden = false;
  $('storage').textContent = '本机存储不可用，请在离开前导出报告。';
}
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
  if (saved.model) $('model').value = saved.model;
  runs = saved.runs || {};
  additions = saved.additions || [];
  ref = saved.ref || {};
} catch { warn(); }
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify({model:validModel()?textModel():undefined, runs, additions, ref})); }
  catch { warn(); }
}
function samples(s) { return [...s.examples, ...additions.filter(x => x.suite === s.id)]; }
function expected(x) { return ref[x.id] || x.expected; }
function result(x) { return runs[variantId(model(),x.id.startsWith('spacing-'))]?.[x.id]; }
function question(s) { return enhanced() && s.id==='spacing' ? reviewQuestion : s.question; }
function request(s, x) {
  if (engine) return {...audioJev.request(s,x,engine),audio:audioJev.origin(x)+' · WAV 16 kHz 单声道（省略音频数据）'};
  const state={...x.state};
  if(enhanced() && s.id==='spacing'){
    state.joined=state.left+state.right;
    state.spaced=state.left+' '+state.right;
  }
  return {model:model(),state,questions:{[s.id]:question(s)}};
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
  return {total:list.length, valid:valid.length, correct, wrong:valid.length-correct,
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
  const groups = suites.map(s => {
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
  $('groups').replaceChildren(...groups);
  $('groups').scrollLeft = offset;
  const list = samples(current), available=list.filter(audioJev.has);
  const v = stats(list), pending = list.filter(x => ready(x) && status(x) === 'pending');
  const untested = available.filter(x=>status(x)==='pending');
  $('pairedRun').hidden = !!engine || running || !untested.length;
  $('pairedRun').textContent = '只测配音题 '+untested.length+' 道';
  $('audioInfo').hidden = !engine;
  $('comparison').hidden = !compare();
  if (compare()) showPairing(list);
  $('experiment').hidden=!!engine || current.id!=='spacing';
  $('variant').disabled=running;
  $('replay').disabled=running || !v.valid;
  $('recall').textContent='应复核命中 '+v.reviewHits+'/'+v.reviewNeeded+' · 误报 '+(v.abstained-v.reviewHits);
  $('judge').textContent=engine?'音频 / 文本':bailian?'百炼 / Jev':compare()?'新版 / 原版':'Jev 判断';
  $('setup').closest('main').classList.toggle('bailian-mode',bailian);
  $('setup').closest('main').classList.toggle('audio-mode',!!engine);
  for (const b of modes) {
    b.disabled=running;
    b.setAttribute('aria-pressed',String(b.value===(bailian?'bailian':engine)));
  }
  if(engine) {
    $('audioInfo').textContent=engine+' · 已配音 '+available.length+' / '+list.length+' 题。'+
      '通过 Hugging Face 公共 Space 发送音频和题目。点原文试听或添加录音，缺音频的题会跳过。';
  }
  $('total').textContent = suites.flatMap(samples).length + ' 题';
  $('title').textContent = current.name;
  $('progress').textContent = '有效回答 ' + v.valid + ' / ' + v.total;
  $('intro').textContent = current.id === 'spacing' ? '沿用 Editor 的判断指令。只看接缝两侧，选择加空格、直接拼接或交给人工复核。' : current.question.instructions;
  if(!engine && current.id==='spacing' && enhanced()) $('intro').textContent='同时比较两种拼接结果。两种写法都说得通、缺少排版约定或证据不足时，优先交给人工复核。新版独立计分。';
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
  $('export').disabled = running || !suites.flatMap(samples).some(result);
  $('model').disabled = running;
  $('key').disabled = running || !online || bailian || !!engine;
  $('bailianKey').disabled = running || !bailian || !canUseBailian;
  $('region').disabled = $('workspace').disabled = running;
  $('workspace').placeholder = $('region').value==='beijing'?'北京留空用试用域名':'新加坡必填';
  $('add').disabled = running;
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
  if(!engine && current.id==='spacing') visibleFilters.missed='漏复核';
  if(engine) visibleFilters.paired='有音频';
  if(compare()) visibleFilters.different='分歧';
  $('filters').replaceChildren(...Object.entries(visibleFilters).map(([key,text]) => {
    const b = button(text+' '+list.filter(x=>match(x,key)).length, () => { filter=key; render(); });
    b.setAttribute('aria-pressed',String(key===filter)); return b;
  }));
}
function row(x) {
  const r = result(x), st = status(x);
  const tr = node('div', null, 'cols row ' + st);
  const sample = button('', () => detail(x), 'sample');
  sample.append(node('small', x.id.replace(current.id+'-','#')));
  const fragments = node('span',null,'fragments');
  for (const [i,[key,value]] of Object.entries(x.state).entries()) {
    if (i && current.fields === pair) fragments.append(node('b','│','seam'));
    const part = node('span',value || '（空）');
    if (current.fields !== pair && Object.keys(x.state).length>1) part.prepend(node('small',current.fields[key]+' '));
    fragments.append(part);
  }
  if (current.fields === pair) fragments.classList.add('inline');
  if(engine || audioJev.has(x)) fragments.append(node('small',audioJev.has(x)?'♫ '+audioJev.origin(x):'＋ 添加音频','clip-tag'));
  sample.append(fragments);
  const prediction = r?.error ? '请求失败' : r ? (st==='ok'?'✓ ':'✕ ')+label(current,r.choice) : '待测';
  const answer=node('span',!ready(x)&&!r?'未配音':prediction,'prediction');
  if(compare()){
    const text=baseline(x);
    answer.append(node('small',(engine?'文本 ':bailian?'Jev ':'原版 ')+(text?.choice?label(current,text.choice):text?.error?'失败':'待测'),'pair-result'));
    if (engine && r?.source && r.source!==audioJev.origin(x)) answer.append(node('small','上次 · '+r.source,'pair-result'));
  }
  tr.append(sample,node('span',label(current,expected(x)),'reference'),answer,
    node('span',Number.isFinite(r?.confidence) ? percent(r.confidence,1) : '—','confidence'),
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
  if(compare() && baseline(x)?.choice){
    const title=engine||bailian?textModel():'原版';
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
  if (additions.includes(x)) {
    body.push(button('删除自定义题',()=>modal('删除这道题？',
      [node('p','将删除本题及其在所有模型下的成绩，其他题目不受影响。')],
      [button('取消',()=>detail(x)),button('确认删除',()=>{
        additions=additions.filter(item=>item!==x);
        delete ref[x.id];audioJev.remove(x);
        for (const scores of Object.values(runs)) delete scores[x.id];
        save();closeModal();render();
      },'primary')]),'',running));
  }
  modal(s.name+' · '+x.id,body,[...(engine||bailian?[]:[button('导出 Signal',signal)]),button('复制为新题',()=>addCase(x), '',running),
    button(r?'重新测试':'测试这一题',()=>confirmRun([x]),'primary',running || !ready(x))]);
}
function addCase(source) {
  const s=current, fields = Object.keys(s.fields).map(k=>{
    const el = node('textarea'); el.rows=2;el.maxLength=400;el.value=source?.state[k] || '';return [k,el];
  });
  const sel = selectReference(source ? expected(source) : Object.keys(s.labels)[0]);
  const msg=node('p','仅填可发送的样例。自定义题及成绩会保存在当前浏览器并随报告导出。');
  const add=()=>{
    const state = Object.fromEntries(fields.map(([k,el])=>[k,el.value]));
    if (fields.some(([k,el])=>!el.value.trim() && !(s.id==='punct' && k==='next'))) {msg.textContent='请填写所有片段。';return;}
    if (s.id==='spacing') {
      state.left=Array.from(state.left).slice(-48).join('');
      state.right=Array.from(state.right).slice(0,48).join('');
    }
    const x={suite:s.id,state,expected:sel.value,reason:'自定义参考答案',id:s.id+'-user-'+Date.now()};
    additions.push(x);save();filter='all';render();detail(x);
  };
  modal('添加样例 · '+s.name,[...fields.map(([k,el])=>field(s.fields[k],el)),field('参考答案',sel),msg],
    [button('取消',closeModal),button('添加并预览',add,'primary')]);
}
function confirmRun(list) {
  if (!list.length || running) return;
  if (!online) {
    modal('从本机启动实测',[node('p','双击工具目录中的 start.cmd，或运行以下命令。文本 Jev 和百炼分别使用各自的密钥。'),
      node('pre','python tools/jev-eval/serve.py'),node('p','离线预览与本机服务的浏览器存储相互独立。')],[button('知道了',closeModal)]); return;
  }
  if (bailian && !canUseBailian) {
    closeModal();notice('本机服务版本较旧，请关闭原服务后重新运行新版 start.cmd。',true);return;
  }
  if (bailian && !bailianHost()) {
    closeModal();$('bailianAdvanced').open=true;notice('请检查工作空间 ID。新加坡必填，只能输入小写字母、数字和短横线。',true);$('workspace').focus();return;
  }
  if (!engine && !bailian && !validModel()) {closeModal();notice('请填写有效的 Jev 模型 ID。',true);$('model').focus();return;}
  const keyInput=$(bailian?'bailianKey':'key');
  if (!engine && !/^[!-~]{1,1024}$/.test(keyInput.value.trim())) {
    closeModal();notice('请先粘贴'+(bailian?'百炼':' TypeSafe')+' API Key。',true);keyInput.focus();return;
  }
  const choice = node('select');
  list.forEach((x,i)=>choice.add(new Option(x.id+'　'+Object.values(x.state)[0].slice(0,26),i)));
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
    node('p','通过本机服务将所选文本和指令发到 '+(bailian?(bailianHost().startsWith('trial.')?'阿里云百炼':bailianHost()):'api.typesafe.ai')+'。不发送音频或参考答案。每题独立请求，重测会替换该题成绩。遇到错误即暂停。')];
  if(engine){
    const own=list.filter(audioJev.custom).length;
    body.splice(0,body.length,
      node('p',model()+' · '+list.length+' 道题，每题上传一次并请求一次判断','feedback'),
      node('p','将向 Hugging Face 的 FunAudioLLM/qwen-audio-jev 公共 Space 发送 '+own+' 段自选录音、'+(list.length-own)+' 段合成语音，以及对应的字幕、问题和选项。请勿上传私密内容。不会发送 TypeSafe 密钥或参考答案。重测会替换原成绩。'));
  }
  if(!engine && current.id==='spacing')body.push(node('p','空格判断指令 · '+$('variant').selectedOptions[0].text));
  if(list.length>1)body.push(field('逐题预览请求',choice));
  if(engine)body.push(player);
  modal('确认测试 · '+current.name,[...body,json],[button('取消',closeModal),button('确认发送 '+list.length+' 题',()=>{closeModal();run(list);},'primary')]);
}
async function run(list) {
  const key=engine?'':$(bailian?'bailianKey':'key').value.trim(), s=current, id=runId(s);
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
      else headers.Authorization='Bearer '+key;
      if(bailian){
        headers['X-Bailian-Region']=$('region').value;
        headers['X-Bailian-Workspace']=$('workspace').value.trim();
      }
      const response=await fetch(engine?'/api/audio-jev':bailian?'/api/bailian':'/api/systemone',{method:'POST',redirect:'error',
        headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(engine?210000:35000)});
      const error={401:'密钥无效',403:'无访问权限',429:'达到频率或额度限制',502:'响应格式异常',503:'服务暂时不可用'};
      if (bailian) Object.assign(error,{400:'百炼请求无效，请核对地域、工作空间和题目',401:'请检查百炼密钥及地域',403:'请检查工作空间和决策模型权限',404:'未找到工作空间或决策模型'});
      if (engine) Object.assign(error,{401:'公共 Space 要求登录',403:'公共 Space 拒绝访问',429:'公共 Space 限流',502:'Space 响应异常',503:'公共 Space 忙碌、网络不可用或配额已用完'});
      if (!response.ok) throw new Error(error[response.status] || '请求失败 HTTP '+response.status);
      const answer=await response.json();
      if (!Object.hasOwn(s.labels,answer.choice)) throw new Error('响应选项无效');
      scores[x.id]={...(engine?{source:audioJev.origin(x),probabilities:answer.probabilities}:{}),choice:answer.choice,confidence:Number.isFinite(answer.confidence)?answer.confidence:null,
        ms:Math.round(performance.now()-start),at:new Date().toISOString()};
      count++;save(); render();
    }
    notice((stop?'已停止，':'本次完成，')+'已收到 '+count+' 道有效回答。');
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
  engine=bailian?'':b.value;
  filter='all';
  notice(bailian?(online && !canUseBailian?'请关闭旧版服务，重新运行新版 start.cmd。':'逐题请求百炼，可能计费。请单独输入百炼密钥，页面不读取 MAW 配置。'):engine?'公共演示无需密钥。仅发送确认过的内容。':'逐题请求 TypeSafe，可能计费。参考答案与理由仅用于本机评测。');
  render();
};
$('variant').onchange=()=>{
  filter='all';notice('原版和新版分别计分。切换指令不会发送请求。');render();
};
$('region').onchange=()=>{
  $('workspace').value='';$('bailianKey').value='';
  notice('已切换地域，请填入该地域的工作空间和密钥。');render();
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
$('add').onclick=()=>addCase();
$('model').onchange=()=>{filter='all';render();};
$('cut').oninput=()=>{render();};
$('reset').onclick=()=>{
  modal('清空本组结果？',[node('p','只清空 '+model()+(!engine && current.id==='spacing'?'（'+$('variant').selectedOptions[0].text+'）':'')+' 在「'+current.name+'」的成绩，保留所有样例与参考答案。')],
    [button('取消',closeModal),button('确认清空',()=>{for(const x of samples(current)) delete runs[runId(current)][x.id];save();filter='all';closeModal();render();notice('已清空本组成绩。');},'primary')]);
};
$('export').onclick=()=>download('jev-'+model()+'-'+Date.now(),{
  version:3,spacingPrompt:engine?'audio':enhanced()?'review-v1':'base',...(bailian?{source:'bailian',textModel:textModel()}:{}),...(engine?{textModel:textModel(),source:'FunAudioLLM/qwen-audio-jev'}:{}),generatedAt:new Date().toISOString(),model:model(),threshold:Number($('cut').value)/100,
  suites:suites.map(s=>({id:s.id,name:s.name,summary:stats(samples(s)),question:question(s),...(engine||bailian||(enhanced()&&s.id==='spacing')?{paired:paired(samples(s))}:{}),
    cases:samples(s).map(x=>({...x,...(engine||bailian||(enhanced()&&s.id==='spacing')?{textPrediction:baseline(x)||null}:{}),
      ...(engine?{audioQuestion:audioJev.request(s,x,engine).question}:{}),
      ...(!engine && s.id==='spacing'?{ruleReplay:simulate(x),input:request(s,x).state}:{}),reference:expected(x),prediction:result(x)||null,status:status(x),accepted:accepted(x)}))}))
});
$('local').hidden=online;
if(online && !canUseBailian)notice('请关闭旧版服务，重新运行新版 start.cmd。',true);
if(!online)$('key').placeholder=$('bailianKey').placeholder='请通过 start.cmd 启动';
render();
})();
