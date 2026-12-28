'use strict';

// Keep provider currencies separate. Sum integer billionths before rounding for display.
function jevMoney({currency,nano}){
  const value=(nano/1e9).toFixed(9).replace(/0+$/,'').replace(/\.$/,'');
  return (currency==='USD'?'$':'¥')+value;
}
function jevCostSummary(scores){
  const bills=scores.map(s=>s?.bill).filter(b=>b && Number.isSafeInteger(b.nano) && b.nano>=0);
  const currency=bills[0]?.currency;
  if(!bills.length || bills.some(b=>b.currency!==currency)) return {count:0,total:'—',mean:'—'};
  const nano=bills.reduce((sum,b)=>sum+b.nano,0), count=bills.length;
  return {count,currency,nano,total:jevMoney({currency,nano}),mean:jevMoney({currency,nano:nano/count})};
}

// Read only the benchmark's existing results. Report controls never change the active test.
function initJevReport({$,node,button,banks,runs,samples,expected,label,percent,seamInputs,copyText,displayId,isBusy}) {
  const root=$('reportPage'), link=$('reportLink');
  const bank=$('reportBank'), group=$('reportGroup'), scope=$('reportScope'), filter=$('reportCaseFilter');
  const hidden=new Set();
  const names=new Map();
  let sections=[], summary='', scrollY=0;

  function modelName(id){
    if(id==='decision-model') return '阿里云百炼';
    if(id.startsWith('gpt-6-luna@')) return 'Luna · '+id.split('@')[1];
    if(id.startsWith('deepseek-')) return 'DeepSeek '+(id.startsWith('deepseek-flash@')?'Flash':'Pro')+' · '+id.split('@')[1];
    if(id.startsWith('Qwen-Audio-')) return id.replace('Qwen-Audio-3.1-Jev','Audio-Jev');
    return id;
  }
  function collect(){
    // A change in instruction or context makes a different test, even for the same cue.
    const variants=[{suffix:':spacing-review-v1',name:'优先复核'},...Object.values(seamInputs).filter(v=>v.suffix)];
    const sets=Object.entries(runs).map(([key,answers])=>{
      const suffix=variants.find(v=>key.endsWith(v.suffix))?.suffix || '';
      return {model:key.slice(0,key.length-suffix.length),suffix,answers};
    });
    sections=[];
    names.clear();
    for(const option of $('bank').options){
      const id=option.value;
      for(const s of banks[id] || []){
        const modes=s.seam ? Object.values(seamInputs) : s.id==='spacing' ?
          [{suffix:'',name:'原版'},variants[0]] : [{suffix:'',name:''}];
        const items=samples(s);
        for(const mode of modes){
          const candidates=sets.filter(set=>set.suffix===mode.suffix);
          const title=s.name+(mode.name?' · '+mode.name:'');
          const part={bank:id,bankName:option.text,id:s.id+mode.suffix,title,s,rows:[]};
          for(const x of items){
            const scores=new Map();
            for(const {model,answers} of candidates){
              const r=answers[x.id];
              if(r && (r.choice || r.error)) scores.set(model,r);
            }
            if(scores.size) part.rows.push({part,x,scores,truth:expected(x)});
          }
          if(part.rows.length){
            names.set(id,option.text);
            sections.push(part);
          }
        }
      }
    }
  }
  const shortTime=ms=>ms==null?'—':ms<1000?ms+' ms':(ms/1000).toFixed(2)+' s';
  const answer=(row,id)=>row.scores.get(id)?.choice;
  function measure(rows,id){
    const valid=rows.filter(row=>answer(row,id));
    const correct=valid.filter(row=>answer(row,id)===row.truth).length;
    const times=valid.map(row=>row.scores.get(id).ms).filter(Number.isFinite).sort((a,b)=>a-b);
    const mid=Math.floor(times.length/2);
    const ms=times.length?Math.round((times[mid]+times[Math.floor((times.length-1)/2)])/2):null;
    return {id,n:valid.length,correct,rate:valid.length?correct/valid.length:null,ms,
      accuracy:percent(correct,valid.length),review:valid.filter(row=>answer(row,id)==='unsure').length};
  }
  function table(target,headers){
    const el=$(target);
    el.replaceChildren();
    const tr=el.createTHead().insertRow();
    for(const name of headers){
      const th=node('th',name);th.scope='col';tr.append(th);
    }
    return el.createTBody();
  }
  function rowAt(body,title,cells){
    const tr=body.insertRow(), heading=node('th');heading.scope='row';
    heading.append(title);tr.append(heading);
    for(const cell of cells) tr.insertCell().append(cell);
  }
  function meter(text,value,kind){
    const wrap=node('div',null,'report-meter '+kind);
    if(value!=null){
      const bar=node('meter');bar.min=0;bar.max=1;bar.value=value;
      bar.setAttribute('aria-hidden','true');wrap.append(bar);
    }
    wrap.append(node('strong',text));return wrap;
  }
  function selectGroup(){
    const selected=group.value;
    group.replaceChildren(new Option('全部已测场景',''));
    for(const p of sections.filter(p=>!bank.value || p.bank===bank.value)){
      group.add(new Option((bank.value?'':p.bankName+' / ')+p.title,p.id));
    }
    group.value=[...group.options].some(o=>o.value===selected)?selected:'';
  }
  function renderCases(rows,ids){
    const box=$('caseResults');
    box.replaceChildren();
    const tests={
      different:r=>new Set(ids.map(id=>answer(r,id)).filter(Boolean)).size>1,
      wrong:r=>ids.some(id=>answer(r,id) && answer(r,id)!==r.truth),
      failed:r=>ids.some(id=>r.scores.get(id)?.error),
      all:()=>true
    };
    for(const o of filter.options){
      o.dataset.title ||= o.text;
      o.text=o.dataset.title+' · '+rows.filter(tests[o.value]).length;
    }
    const matches=rows.filter(tests[filter.value]);
    if(!matches.length)box.append(node('p','没有符合筛选条件的题目。','review-note'));
    for(const r of matches){
      const {part,x,truth}=r, s=part.s;
      const item=node('details',null,'report-case'), head=node('summary');
      const state=x.state;
      const text=typeof state.left==='string' && typeof state.right==='string'
        ? state.left+' │ '+state.right : Object.values(state).map(v=>typeof v==='string'?v:JSON.stringify(v)).join(' · ');
      head.append(node('small',part.title+'　'+displayId(s,x)),node('span',text),node('strong','参考 · '+label(s,truth)));
      item.append(head,node('p','初始参考 · '+label(s,x.expected)+'　'+x.reason));
      if(x.context && s.seam && part.id.includes('context')){
        item.append(node('p','前一句　'+(x.context.contextBefore || '—')),node('p','后一句　'+(x.context.contextAfter || '—')));
      }
      if(state.gapMs!=null)item.append(node('p','原始间隔 '+state.gapMs+' ms'));
      for(const id of ids){
        const score=r.scores.get(id), choice=score?.choice;
        const value=choice?(choice===truth?'✓ ':'✕ ')+label(s,choice):score?.error?'请求失败':'未测';
        const line=node('div',null,'case-answer');
        line.append(node('span',modelName(id)),node('strong',value,choice?(choice===truth?'right':'wrong'):''),
          node('small',shortTime(score?.ms)+(score?.bill?' · '+jevMoney(score.bill):'')+(score?.source?' · '+score.source:'')));
        item.append(line);
      }
      box.append(item);
    }
  }
  function draw(auto=false){
    $('reportStatus').textContent='';
    const parts=sections.filter(p=>(!bank.value||bank.value===p.bank) && (!group.value||p.id===group.value));
    const rows=parts.flatMap(p=>p.rows);
    const choices=[...new Set(rows.flatMap(r=>[...r.scores.keys()]))].sort();
    if(choices.every(id=>hidden.has(id))) hidden.clear();
    const ids=choices.filter(id=>!hidden.has(id));
    const active=rows.filter(r=>ids.some(id=>r.scores.has(id)));
    const common=active.filter(r=>ids.every(id=>answer(r,id)));
    if(auto) scope.value=common.length && ids.length>1?'common':'own';
    const shared=scope.value==='common', basis=shared?common:active;
    $('reportMeta').textContent=ids.length+' 个模型配置　/　'+active.length+' 个已测题次　/　'+common.length+' 个共同有效题次';
    $('reportEmpty').hidden=!!ids.length;
    $('reportData').hidden=!ids.length;
    $('reportCopy').disabled=$('reportPrint').disabled=!ids.length;
    $('reportModels').replaceChildren();
    if(!ids.length){
      $('reportEmpty').replaceChildren(node('h3','还没有评测结果'),node('p','回到评测页运行几道题，成绩会保存在当前浏览器。离线预览和本机服务的成绩各自独立。'));
      return;
    }
    for(const id of choices){
      const chip=button(modelName(id),()=>{
        if(hidden.has(id)) hidden.delete(id); else hidden.add(id);
        draw();[...$('reportModels').children].find(b=>b.dataset.model===id)?.focus({preventScroll:true});
      },'',ids.length===1 && ids.includes(id));
      chip.dataset.model=id;
      chip.setAttribute('aria-pressed',String(ids.includes(id)));
      $('reportModels').append(chip);
    }
    const results=ids.map(id=>({
      ...measure(basis,id), valid:active.filter(r=>answer(r,id)).length,
      errors:active.filter(r=>r.scores.get(id)?.error).length
    }));
    results.sort((a,b)=>shared ? (b.rate??-1)-(a.rate??-1) || (a.ms??Infinity)-(b.ms??Infinity) : b.valid-a.valid);
    const sorted=results.map(r=>r.id);
    const maxMs=Math.max(1,...results.map(r=>r.ms??0));
    const note=shared ? common.length?'按共同有效题目排序，准确率相同时耗时短的在前。':'没有共同有效题目。请减少对比模型或切到「各自有效作答」。'
      :'按有效题数排列。各模型的题目可能不同。';
    $('reportBasis').textContent=note;
    const priced=id=>/^(gpt-6-luna|deepseek-flash|deepseek-v4-pro)@/.test(id);
    const showCosts=ids.some(priced);
    $('modelResults').classList.toggle('with-costs',showCosts);
    $('costNote').hidden=!showCosts;
    const cols=['模型 / 档位','准确率','正确 / 计分','耗时中位数',...(showCosts?['预估合计','平均每题','有用量']:[]),'弃权','有效','失败'];
    const main=table('modelResults',cols);
    const lines=['MAW · 模型表现',bank.selectedOptions[0].text+' / '+group.selectedOptions[0].text+' / '+scope.selectedOptions[0].text,$('reportMeta').textContent,note,'',cols.join('\t')];
    for(const r of results){
      const count=r.correct+' / '+r.n;
      const time=shortTime(r.ms);
      const cost=jevCostSummary(basis.filter(row=>answer(row,r.id)).map(row=>row.scores.get(r.id)));
      const extra=showCosts?[cost.total,cost.mean,priced(r.id)?cost.count+' / '+r.n:'—']:[];
      rowAt(main,modelName(r.id),[meter(r.accuracy,r.rate,'quality-bar'),count,meter(time,r.ms==null?null:r.ms/maxMs,'time-bar'),...extra,r.review,r.valid,r.errors]);
      lines.push([modelName(r.id),r.accuracy,count,time,...extra,r.review,r.valid,r.errors].join('\t'));
    }
    if(showCosts) lines.push($('costNote').textContent);
    const heads=['场景 / 输入',...sorted.map(modelName)];
    const matrix=table('sceneResults',heads);
    lines.push('',heads.join('\t'));
    $('scenePanel').hidden=!!group.value;
    for(const p of parts){
      if(!p.rows.some(r=>ids.some(id=>r.scores.has(id))))continue;
      const selected=basis.filter(r=>r.part===p);
      const title=(bank.value?'':p.bankName+' / ')+p.title;
      const drill=button(title,()=>{group.value=p.id;filter.value='all';draw();group.focus();});
      const values=sorted.map(id=>{
        const m=measure(selected,id);
        return m.n?m.accuracy+' ('+m.correct+'/'+m.n+')':'—';
      });
      rowAt(matrix,drill,values);
      lines.push([title,...values].join('\t'));
    }
    summary=lines.join('\n');
    if(auto)filter.value=ids.length===1?'all':'different';
    renderCases(active,sorted);
    filter.onchange=()=>renderCases(active,sorted);
  }
  bank.onchange=()=>{group.value='';selectGroup();draw(true);};
  group.onchange=()=>draw(true);
  scope.onchange=()=>draw();
  $('reportPrint').onclick=()=>window.print();
  $('reportCopy').onclick=()=>copyText(summary,'模型成绩汇总',()=>{$('reportStatus').textContent='已复制对比和各场景成绩，不含字幕原文。';});
  function route(){
    const open=location.hash==='#report';
    if(open && isBusy()){
      history.replaceState(null,'',location.pathname+location.search);
      return;
    }
    const url=location.href.split('#')[0];
    link.href=open?url+'#bench':url+'#report';
    link.textContent=open?'← 返回评测':'结果汇总';
    document.body.classList.toggle('show-report',open);
    if(open)scrollY=window.scrollY;
    root.hidden=!open;
    $('benchPage').hidden=open;
    if(open){
      collect();
      const selected=bank.value;
      bank.replaceChildren(new Option('全部题库',''));
      for(const [id,name] of names) bank.add(new Option(name,id));
      if(names.has(selected)) bank.value=selected;
      selectGroup();draw(true);
      window.scrollTo(0,0);
      $('reportTitle').focus({preventScroll:true});
    }else{
      window.scrollTo(0,scrollY);
      link.focus({preventScroll:true});
    }
  }
  link.href=location.href.split('#')[0]+'#report';
  link.onclick=event=>{if(isBusy())event.preventDefault();};
  window.addEventListener('hashchange',route);
  if(location.hash==='#report') route();
}
