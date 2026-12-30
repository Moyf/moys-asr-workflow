function setupPostprocessProgress({make,button,icon}) {
  const card=$("autoPostprocessCard"),head=card.querySelector(".auto-card-head");
  const count=make("span","");
  count.id="asrStepCount";
  count.setAttribute("role","status");
  const toggle=button(t("asr_view_config"));
  toggle.id="asrProgressToggle";
  toggle.setAttribute("aria-controls","autoPostprocessOptions");
  const note=make("p",t("asr_active_plan"));
  note.className="asr-running-note hint";
  head.append(count,toggle);
  head.after(note);
  const jump=button("");
  jump.id="asrStepJump";
  jump.setAttribute("aria-controls",card.id);
  $("taskProgressDetail").after(jump);
  const rows=new Map();
  const clock=()=>new Date().toLocaleTimeString(document.documentElement.lang || undefined,{hour12:false});
  const duration=seconds=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,"0")).join(":");
  let active,run,timer;
  function showProgress(show) {
    card.classList.toggle("asr-progress-view",show);
    toggle.textContent=t(show ? "asr_view_config" : "asr_back_progress");
  }
  toggle.onclick=()=>showProgress(!card.classList.contains("asr-progress-view"));
  jump.onclick=()=>{
    if(!active)return;
    showProgress(true);
    active.line.focus({preventScroll:true});
    active.line.scrollIntoView({block:"center",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});
  };
  function reset() {
    clearInterval(timer);
    const focus=jump===document.activeElement || toggle===document.activeElement || document.activeElement?.closest(".asr-step-run");
    card.classList.remove("asr-has-progress","asr-progress-view");
    document.body.classList.remove("asr-post-running");
    for(const item of rows.values())item.view.remove();
    rows.clear();
    count.textContent="";
    count.removeAttribute("aria-label");
    jump.textContent="";
    active=run=null;
    if(focus)$("autoPostprocessEnabled").focus({preventScroll:true});
  }
  function prepare(steps) {
    reset();
    if(!steps.length)return;
    // A later edit to next run's settings must not relabel an in-flight step.
    run={total:steps.length};
    note.textContent = t("asr_active_plan");
    let previous="";
    for(const {id} of steps){
      const row=card.querySelector('[data-auto-step-row="'+id+'"]');
      if(!row)continue;
      const name=row.querySelector(".auto-step-name [data-i18n]").textContent.trim();
      const source=row.querySelector(".auto-step-hint").textContent.trim();
      const view=make("details","");
      view.className="asr-step-run";
      view.dataset.phase="waiting";
      const line=make("summary","");
      const mark=make("span",String(rows.size+1));
      mark.className="asr-step-mark";
      mark.setAttribute("aria-hidden","true");
      const info=make("span",source);
      info.className="asr-step-data";
      const elapsed=make("time","");
      const status=make("span",t("task_progress_waiting"));
      status.className="asr-step-state";
      const description=make("div",previous ? t("asr_after_step").replace("{step}", previous) : t("asr_after_task"));
      description.className="asr-step-details";
      line.append(mark,make("strong",name),info,elapsed,status,icon("i-chev"));
      view.append(line,description);
      row.append(view);
      rows.set(id,{view,line,mark,info,elapsed,status,description,source,name});
      previous=name;
    }
  }
  // The backend decides whether the selected steps can share one review.
  // Only fold the progress rows, leaving next run's settings untouched.
  function combine(options) {
    const ids = ["proofread", "resegment"].filter(id => options?.[id] && rows.has(id));
    const item = rows.get(ids[0]);
    if (!item) return;
    for (const id of ids.slice(1)) {
      rows.get(id).view.remove();
      rows.delete(id);
    }
    item.name = t("toolbox_combo");
    item.line.querySelector("strong").textContent = item.name;
    item.source = ["proofread", "resegment", "bold"].filter(id => options[id]).map(id => t("combo_" + id)).join(" + ");
    item.info.textContent = item.source;
    let index = 0, previous = "";
    for (const row of rows.values()) {
      index++;
      if (row.view.dataset.phase === "waiting") {
        row.mark.textContent = String(index);
        if (previous) row.description.textContent = t("asr_after_step").replace("{step}", previous);
      }
      previous = row.name;
    }
    run.combo = item;
    run.total = rows.size;
  }
  function tick(){
    if(active?.view.dataset.phase==="active")active.elapsed.textContent=duration((performance.now()-active.started)/1000);
  }
  function begin(item,event) {
    const first=!card.classList.contains("asr-has-progress");
    if(first) {
      card.classList.add("asr-has-progress");
      document.body.classList.add("asr-post-running");
      showProgress(true);
      timer=setInterval(tick,1000);
    }
    active=item;
    item.started=performance.now();
    item.startTime=clock();
    item.view.dataset.phase="active";
    item.line.setAttribute("aria-current","step");
    item.status.textContent=t("asr_step_active");
    item.description.textContent=t("asr_step_started").replace("{time}", item.startTime);
    count.textContent=t("asr_step_number").replace("{index}", event.index).replace("{total}", event.total || run.total);
    count.setAttribute("aria-label",count.textContent+" · "+item.name+" · "+t("asr_step_active"));
    jump.textContent=item.name;
    jump.setAttribute("aria-label",t("asr_step_jump").replace("{step}", item.name));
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
      item.bar.setAttribute("aria-label",t("asr_step_progress").replace("{step}", item.name));
      item.quantity=make("span","");
      item.info.replaceChildren(item.bar,item.quantity);
      item.info.classList.add("measured");
    }
    const unit = t(frame ? "asr_step_frames" : "asr_step_batches");
    // Both OCR frame and LLM batch notifications fire before the unit is processed.
    const completed=finished?current:(event.completed ?? current-1);
    item.bar.max=total;
    item.bar.value=completed;
    item.bar.setAttribute("aria-valuetext",t("asr_step_completed").replace("{index}", completed).replace("{total}", total));
    const text=unit.replace("{index}", current).replace("{total}", total);
    item.quantity.textContent=text;
    item.quantity.classList.toggle("retry",event.attempt>1);
    if(event.attempt>1)item.quantity.textContent+=" · "+t("asr_step_retry");
    jump.textContent=item.name+" · "+text;
    item.description.textContent=[item.source,item.bar.getAttribute("aria-valuetext"), t("asr_step_started").replace("{time}", item.startTime)].filter(Boolean).join(" · ");
  }
  function finish(item,event) {
    const phase={step_done:"done",step_skipped:"skipped",failed:"failed",cancelled:"cancelled"}[event.stage];
    item.view.dataset.phase=phase;
    item.line.removeAttribute("aria-current");
    item.mark.replaceChildren(phase==="done"?icon("i-check"):document.createTextNode(phase==="failed"?"!":"–"));
    item.status.textContent=t(phase === "cancelled" ? "asr_step_stopped" : "task_progress_" + phase);
    const seconds=event.elapsedSeconds??(item.started==null?0:(performance.now()-item.started)/1000);
    item.elapsed.textContent=duration(seconds);
    item.info.classList.remove("measured");
    item.info.textContent=item.source;
    const amount=item.bar && phase==="done"?t(event.step==="ocr" ? "asr_step_frames" : "asr_step_batches").replace("{index}",item.bar.max).replace("{total}",item.bar.max):"";
    const range=item.startTime?item.startTime+" – "+clock():"";
    item.description.textContent=[amount,range,event.warning].filter(Boolean).join(" · ");
  }
  function onEvent(event) {
    if(!run)return;
    if(["done","error","background_task_finished"].includes(event.type))return reset();
    if(event.type!=="postprocess_pipeline")return;
    if(event.step==="combo" && event.stage==="step_start")combine(event.comboOptions);
    const item=event.step==="combo" ? run.combo : rows.get(event.step)||(!event.step && active);
    if(event.stage==="done") {
      count.textContent=t("asr_processing_done");
      count.removeAttribute("aria-label");
      jump.textContent=t("asr_view_steps");
      jump.removeAttribute("aria-label");
      return;
    }
    if(!item)return;
    if(event.stage==="step_start")begin(item,event);
    else if(event.stage==="detail" && item===active && item.view.dataset.phase==="active")detail(item,event);
    else if(["step_done","step_skipped","failed","cancelled"].includes(event.stage))finish(item,event);
  }
  return {prepare,onEvent,reset};
}
