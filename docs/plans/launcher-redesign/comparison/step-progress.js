// Keep the simulated service separate from the renderer. The counts follow the
// same start / detail / step_done events that the Launcher receives.
function queueReviewPostprocess(steps,runId,timeline) {
  const event=(seconds,stage,values={})=>timeline.push([seconds,{type:"postprocess_pipeline",runId,stage,...values}]);
  const total=steps.length;
  event(0,"start",{total});
  steps.forEach(({id},i)=>{
    const step={step:id,index:i+1,total};
    const batches={proofread:8,resegment:5,translate:6}[id]||0;
    const frames=id==="ocr"?12:0;
    const duration=batches?1.75:frames?0.75:0;
    const count=batches||frames;
    event(count?0:3.5,"step_start",step);
    for(let current=1;current<=count;current++){
      const values={step:id,current,total:count};
      event(duration,"detail",{...values,key:batches?"toolbox_status_llm_batch":"toolbox_status_ocr_frame"});
      if(batches)event(0,"detail",{...values,key:"toolbox_status_llm_batch_done"});
    }
    event(0,"step_done",{...step,elapsedSeconds:count?count*duration:3.5});
  });
  event(0.9,"done",{total});
}

function setupReviewStepProgress({make,button,icon}) {
  const card=$("autoPostprocessCard"),head=card.querySelector(".auto-card-head");
  const count=make("span","");
  count.id="reviewStepCount";
  count.setAttribute("role","status");
  const toggle=button("查看配置");
  toggle.id="reviewProgressToggle";
  toggle.setAttribute("aria-controls","autoPostprocessOptions");
  const note=make("p","本次任务仍按启动时的配置执行。");
  note.className="review-running-note hint";
  head.append(count,toggle);
  head.after(note);
  const jump=button("");
  jump.id="reviewStepJump";
  jump.setAttribute("aria-controls",card.id);
  $("taskProgressDetail").after(jump);
  const rows=new Map();
  const clock=()=>new Date().toLocaleTimeString("zh-CN",{hour12:false});
  const duration=seconds=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,"0")).join(":");
  let active,run,timer;
  function showProgress(show) {
    card.classList.toggle("review-progress-view",show);
    toggle.textContent=show?"查看配置":"返回进度";
  }
  toggle.onclick=()=>showProgress(!card.classList.contains("review-progress-view"));
  jump.onclick=()=>{
    if(!active)return;
    showProgress(true);
    active.line.focus({preventScroll:true});
    active.line.scrollIntoView({block:"center",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  };
  function reset() {
    clearInterval(timer);
    const focus=jump===document.activeElement || toggle===document.activeElement || document.activeElement?.closest(".review-step-run");
    card.classList.remove("review-has-progress","review-progress-view");
    document.body.classList.remove("review-post-running");
    for(const item of rows.values())item.view.remove();
    rows.clear();
    count.textContent="";
    active=run=null;
    if(focus)$("autoPostprocessEnabled").focus({preventScroll:true});
  }
  function prepare(steps,runId,timeline,direct) {
    reset();
    if(!steps.length)return;
    // A later edit to next run's settings must not relabel an in-flight step.
    run={id:runId,direct,total:steps.length};
    let previous="";
    for(const {id} of steps){
      const row=card.querySelector('[data-auto-step-row="'+id+'"]');
      if(!row)continue;
      const name=row.querySelector(".auto-step-name [data-i18n]").textContent.trim();
      const source=row.querySelector(".auto-step-hint").textContent.trim();
      const view=make("details","");
      view.className="review-step-run";
      view.dataset.phase="waiting";
      const line=make("summary","");
      const mark=make("span",String(rows.size+1));
      mark.className="review-step-mark";
      mark.setAttribute("aria-hidden","true");
      const info=make("span",source);
      info.className="review-step-data";
      const elapsed=make("time","");
      const status=make("span","等待中");
      status.className="review-step-state";
      const description=make("div",previous?"在「"+previous+"」完成后执行。":"转写完成后执行。");
      description.className="review-step-details";
      line.append(mark,make("strong",name),info,elapsed,status,icon("review-chev"));
      view.append(line,description);
      row.append(view);
      rows.set(id,{view,line,mark,info,elapsed,status,description,source,name});
      previous=name;
    }
    queueReviewPostprocess(steps,runId,timeline);
  }
  function tick(){
    if(active?.view.dataset.phase==="active")active.elapsed.textContent=duration((performance.now()-active.started)/1000);
  }
  function begin(item,event) {
    const first=!card.classList.contains("review-has-progress");
    if(first) {
      card.classList.add("review-has-progress");
      document.body.classList.add("review-post-running");
      showProgress(true);
      timer=setInterval(tick,1000);
      // Only the direct preview scrolls on load. Normal tasks never take over the scroll position.
      if(run.direct)requestAnimationFrame(()=>card.scrollIntoView({block:"start"}));
    }
    active=item;
    item.started=performance.now();
    item.startTime=clock();
    item.view.dataset.phase="active";
    item.line.setAttribute("aria-current","step");
    item.status.textContent="处理中";
    item.description.textContent="开始于 "+item.startTime;
    count.textContent="第 "+event.index+" / "+run.total+" 步";
    count.setAttribute("aria-label",count.textContent+"，"+item.name+"处理中");
    jump.textContent=item.name;
    jump.setAttribute("aria-label","定位到正在处理的步骤，"+item.name);
    tick();
  }
  function detail(item,event) {
    const frame=event.key==="toolbox_status_ocr_frame";
    const finished=event.key==="toolbox_status_llm_batch_done";
    if(!frame && !finished && event.key!=="toolbox_status_llm_batch")return;
    const current=Number(event.current), total=Number(event.total);
    if(!Number.isInteger(current) || !Number.isInteger(total) || current<1 || current>total)return;
    if(!item.bar) {
      item.bar=make("progress","");
      item.bar.setAttribute("aria-label",item.name+"进度");
      item.quantity=make("span","");
      item.info.replaceChildren(item.bar,item.quantity);
      item.info.classList.add("measured");
    }
    const unit=frame?"帧":"批";
    // Both OCR frame and LLM batch notifications fire before the unit is processed.
    const completed=finished?current:current-1;
    item.bar.max=total;
    item.bar.value=completed;
    item.bar.setAttribute("aria-valuetext","已完成 "+completed+" / "+total+" "+unit);
    const text="第 "+current+" / "+total+" "+unit;
    item.quantity.textContent=text;
    item.quantity.classList.toggle("retry",event.attempt>1);
    if(event.attempt>1)item.quantity.textContent+=" · 重试";
    jump.textContent=item.name+" · "+text;
    item.description.textContent=[item.source,"已完成 "+completed+" "+unit,"开始于 "+item.startTime].filter(Boolean).join(" · ");
  }
  function finish(item,event) {
    const phase={step_done:"done",step_skipped:"skipped",failed:"failed",cancelled:"cancelled"}[event.stage];
    item.view.dataset.phase=phase;
    item.line.removeAttribute("aria-current");
    item.mark.replaceChildren(phase==="done"?icon("i-check"):document.createTextNode(phase==="failed"?"!":"–"));
    item.status.textContent={done:"已完成",skipped:"已跳过",failed:"失败",cancelled:"已停止"}[phase];
    const seconds=event.elapsedSeconds??(item.started==null?0:(performance.now()-item.started)/1000);
    item.elapsed.textContent=duration(seconds);
    item.info.classList.remove("measured");
    item.info.textContent=item.source;
    const amount=item.bar && phase==="done"?"共 "+item.bar.max+(event.step==="ocr"?" 帧":" 批"):"";
    const range=item.startTime?item.startTime+" – "+clock():"";
    item.description.textContent=[amount,range,event.warning].filter(Boolean).join(" · ");
  }
  function onEvent(event) {
    if(!run || (event.runId && event.runId!==run.id))return;
    if(["done","error","background_task_finished"].includes(event.type))return reset();
    if(event.type!=="postprocess_pipeline")return;
    const item=rows.get(event.step)||(!event.step && active);
    if(event.stage==="done") {
      count.textContent="处理结束";
      count.removeAttribute("aria-label");
      jump.textContent="查看处理步骤";
      jump.removeAttribute("aria-label");
      return;
    }
    if(!item)return;
    if(event.stage==="step_start")begin(item,event);
    else if(event.stage==="detail" && item===active && item.view.dataset.phase==="active")detail(item,event);
    else if(["step_done","step_skipped","failed","cancelled"].includes(event.stage))finish(item,event);
  }
  return {prepare,onEvent};
}
