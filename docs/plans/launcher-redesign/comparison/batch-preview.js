// Only the integrated review uses these samples. Unrecognised files have no invented durations.
const reviewQueueMedia = new Map([
  ["D:\\Videos\\访谈\\访谈-第一期.mp4",1421],["D:\\Videos\\访谈\\访谈-第二期.mp4",1502],
  ["E:\\Podcast\\播客-番外.m4a",1405],[reviewMedia,1421],["D:\\Demo\\clip.mp4",86]
]);
function reviewDuration(seconds) {
  return [Math.floor(seconds/3600)||null,Math.floor(seconds/60)%60,seconds%60]
    .filter(v=>v!==null).map((v,i,a)=>String(v).padStart(!i&&a.length===3?1:2,"0")).join(":");
}
function reviewLibraryIcon(icon,id) {
  const el=document.createElement("span");
  el.className="review-file-thumb";
  el.append(icon(id));
  return el;
}
function reviewIconButton(el,icon,id,label) {
  el.title=label;
  el.setAttribute("aria-label",label);
  el.className="review-icon-btn";
  el.replaceChildren(icon(id));
}
function reviewLabel(node,text) {
  node.removeAttribute("data-i18n");
  node.textContent=text;
  return node;
}

function setupReviewBatch({make,button,icon}) {
  const page=$("pageBatch"), queue=$("batchQueue"), drop=$("batchDropZone");
  const card=page.querySelector(".batch-shared-settings");
  reviewLabel($("pageBatchTitle"),"批量转写");
  reviewLabel(page.querySelector(".page-sub"),"按队列顺序逐个处理，所有文件共用本次批量设置。");
  card.before($("batchQueueCard"));
  $("batchQueueCard").append(drop);
  reviewLabel(drop,"");
  const count=make("span","");
  count.className="review-chip";
  count.setAttribute("aria-live","polite");
  $("batchQueueCount").after(count);
  reviewLabel($("batchAddFiles"),"添加文件").prepend(icon("review-plus"));
  reviewLabel($("batchClear"),"清空");
  $("batchClear").addEventListener("click",()=>$("batchDropNotice").classList.add("hidden"));

  const header=make("div","");
  header.className="review-library-heading";
  const source=make("select","");
  source.id="reviewBatchSource";
  source.setAttribute("aria-label","本次批量使用的转写配置");
  function refreshSources() {
    const previous=source.value;
    const group=make("optgroup","");
    group.label="识别预设";
    for(const {name} of reviewPresets.values()) group.append(new Option("预设 · "+name,name));
    source.replaceChildren(new Option("当前转写配置",""),group);
    if(reviewPresets.has(previous))source.value=previous;
  }
  header.append(make("h2","本次批量设置"),source);
  const summary=make("div","");
  summary.className="review-batch-summary";
  summary.setAttribute("aria-live","polite");
  const model=make("div",""), options=make("span",""), steps=make("span","");
  const edit=reviewLabel($("batchEditSettings"),"在转写页修改");
  summary.append(make("strong","转写模型"),model,make("strong","转写配置"),options,make("strong","自动后处理"),steps);
  const only=$("batchSrtOnly"), toggle=only.parentElement;
  const caption=make("span","");
  caption.append(make("strong","只生成字幕"),make("small","仅输出 SRT，跳过工程和波形。"));
  only.className="auto-head-switch";
  toggle.replaceChildren(caption,only);
  const notice=reviewLabel($("batchManuscriptNotice"),"");
  notice.append(icon("i-doc"),make("span","批量不支持逐文件指定文稿，将跳过文稿匹配。单文件设置不受影响。"));
  card.prepend(header,summary,toggle);
  let locked=false, selection;
  function syncSettings() {
    const preset=reviewPresets.get(source.value);
    const binding=preset?.binding||reviewModel();
    const {providerId,modelId,custom,label}=binding;
    const service=state.config.providers.find(p=>p.id===providerId);
    const spec=service?.models.find(m=>m.id===modelId);
    const fields=preset?.options||collectAsrPreset();
    const current=providerId===provider().id;
    const needsKey=service?.requiresApiKey!==false && providerId!=="local";
    const key=needsKey && ((current && $("apiKey").value.trim()) || service?.apiKey) || "";
    const error=!spec?"模型不可用":providerId==="deepseek"?"无时间码，无法生成字幕":
      needsKey && !key?"未配置密钥":apiKeyFormatInvalid(key)?"密钥格式有误":"";
    const [vendor,...detail]=label.split(" · ");
    model.replaceChildren(make("span",vendor));
    if(detail.length)model.append(make("code",detail.join(" · ")));
    if(needsKey||error) {
      const status=make("span",error||(key===service.apiKey?"密钥已配置":"密钥未保存"));
      status.className="review-chip "+(error||key!==service?.apiKey?"caution":"success");
      model.append(status);
    }
    const parts=[];
    const language=service?.supportsLanguage===false?"":fields.language;
    if(service?.supportsLanguage!==false) {
      const names=new Map([...$("language").options].map(o=>[o.value,o.text.split(" / ")[0]]));
      parts.push(language?language.split(",").map(id=>names.get(id)||id).join("、"):"自动识别");
    }
    if(fields.testRun)parts.push("仅前 2 分钟");
    if(modelId.includes("qwen-audio") && (fields.qwenAudioHotwordsMode==="file"?fields.qwenAudioHotwordsFile:fields.qwenAudioHotwords.trim()))parts.push("热词");
    if(!only.checked) {
      if(fields.generateKeyframes)parts.push(fields.generateThumbnails?"高精度缩略图":"缩略图");
      if(fields.generateSpectral)parts.push("频谱");
      if(spec?.supportsSpeaker && fields.speakerColors)parts.push("说话人配色");
    }
    if(fields.debugRaw)parts.push("调试模式");
    options.textContent=parts.join(" · ")||"默认";
    options.classList.toggle("review-limited",fields.testRun);
    const plan=launcherRuntime.getAutoPostprocessPayload();
    const names={replace:"固定替换",proofread:"AI 校对",resegment:"重新断句",ocr:"OCR 去重",translate:"翻译",burn:"烧录字幕"};
    const active=plan.steps.filter(s=>plan.enabled && s.enabled && names[s.id]);
    steps.replaceChildren(make("span",active.map(s=>names[s.id]).join(" → ")||"未启用"),edit);
    selection={preset,providerId,modelId,custom,key,error,language,speaker:spec?.supportsSpeaker};
    source.disabled=only.disabled=edit.disabled=locked;
    $("startBatch").disabled=locked || !queue.children.length || Boolean(error);
    $("startBatch").title=error?error+"，请检查转写模型或更换预设":"";
  }
  // Apply to the new batch payload only. Never load a preset into the single-file form.
  function apply(settings) {
    const {preset,providerId,modelId,custom,key,language,speaker}=selection;
    if(preset) {
      const fields=preset.options;
      for(const [id,value] of Object.entries(fields)) if(Object.hasOwn(settings,id))settings[id]=value;
      for(const id of ASR_SHARED_PROMPT_INPUTS)settings[id]=fields.promptContext;
      Object.assign(settings,{providerId,modelId,language,apiKey:key,device:fields.localDevice,
        openaiModel:providerId==="openai"?custom||modelId:"",qwenKeepDialect:fields.qwenAudioKeepDialect,
        alignmentModel:providerId==="local"?fields.recognitionAlignmentModel:"",
        fireredPunc:modelId.includes("firered")?fields.fireRedPunc:"ct-punc"});
    }
    if(!speaker)settings.speakerColors=false;
    if(settings.batchSrtOnly) {
      settings.generateKeyframes=settings.generateThumbnails=settings.generateSpectral=settings.speakerColors=false;
    }
    for(const step of settings.autoPostprocess.steps)if(["match","cleanup"].includes(step.id))step.enabled=false;
  }
  function readiness(){
    if(!queue.children.length)return "请先添加文件";
    if(selection?.error)return selection.error+"，请检查转写模型或更换预设";
    const label=source.value?"预设「"+source.value+"」":"当前转写配置";
    return queue.children.length+" 个文件 · "+label+(only.checked?" · 只生成字幕":"");
  }
  source.onchange=only.onchange=()=>{syncSettings();launcherWorkflow.refresh();};
  refreshSources();
  window.addEventListener("mawpagechange",()=>{
    if(reviewRoute()==="batch"){refreshSources();syncSettings();}
  });

  let phase=3;
  function render(items,running,redraw) {
    locked=running;
    const total=items.every(i=>reviewQueueMedia.has(i.mediaPath)) && items.reduce((s,i)=>s+reviewQueueMedia.get(i.mediaPath),0);
    count.textContent=items.length+" 个文件"+(total?" · 共 "+reviewDuration(total):"");
    count.hidden=!items.length;
    drop.tabIndex=running?-1:0;
    drop.replaceChildren(icon("i-upload"),document.createTextNode(items.length?"继续拖入文件追加到队列":"拖入视频或音频，或点击添加文件"));
    const move=(from,to)=>{
      if(running || from===to || from<0 || from>=items.length || to<0 || to>=items.length)return;
      items.splice(to,0,items.splice(from,1)[0]);
      redraw();
      queue.children[to].querySelector(".review-grip").focus();
    };
    [...queue.children].forEach((row,index)=>{
      const item=items[index], actions=row.querySelector(".batch-row-actions"), status=row.querySelector(".batch-status");
      const grip=button("");
      const name=row.querySelector(".batch-file-name").textContent;
      grip.className="review-grip";
      grip.append(icon("review-grip"));
      grip.disabled=running||items.length<2;
      grip.setAttribute("aria-label","调整 "+name+" 的顺序");
      if(!grip.disabled) {
        grip.title="拖动排序，或按 ↑ ↓ 调整顺序";
        // Pointer capture keeps sorting separate from the Launcher's system-file drop handling.
        grip.onpointerdown=e=>{
          if(e.button!==0 || !e.isPrimary)return;
          grip.setPointerCapture(e.pointerId);
          let target;
          const highlight=event=>{
            target?.classList.remove("review-drag-over");
            const bounds=queue.getBoundingClientRect();
            if(event.clientY<bounds.top+12)queue.scrollTop-=10;
            if(event.clientY>bounds.bottom-12)queue.scrollTop+=10;
            target=document.elementFromPoint(event.clientX,event.clientY)?.closest("#batchQueue .batch-row");
            if(target && target!==row)target.classList.add("review-drag-over");
          };
          grip.onpointermove=highlight;
          grip.onlostpointercapture=()=>{
            target?.classList.remove("review-drag-over");
            grip.onpointermove=grip.onpointerup=grip.onlostpointercapture=null;
          };
          grip.onpointerup=event=>{
            highlight(event);
            if(target)move(index,[...queue.children].indexOf(target));
          };
        };
        grip.onkeydown=e=>{
          if(!["ArrowDown","ArrowUp"].includes(e.key))return;
          e.preventDefault();
          move(index,index+(e.key==="ArrowDown"?1:-1));
        };
      }
      row.querySelector(".batch-index").replaceWith(grip,reviewLibraryIcon(icon,VIDEO_EXTS.has(ext(item.mediaPath))?"review-film":"i-music"));
      const duration=reviewQueueMedia.get(item.mediaPath);
      let detail="";
      if(item.status==="done") {
        status.replaceChildren(icon("i-check"),document.createTextNode("完成"));
        if(item.result?.srtPath)detail="→ "+item.result.srtPath.split(/[\\/]/).at(-1);
      } else if(item.status==="queued") {
        status.textContent="排队";
        detail="等待中";
      }
      if(item.status==="running") {
        status.remove();
        detail="识别中 · 第 "+phase+"/5 段";
        const bar=make("progress","");
        bar.max=5;bar.value=phase;
        bar.setAttribute("aria-label",name+" 识别进度");
        actions.prepend(bar);
      } else {
        status.classList.add("review-chip");
        actions.prepend(status);
      }
      row.querySelector(".batch-path").textContent=[duration?reviewDuration(duration):"",detail].filter(Boolean).join(" · ")||item.mediaPath;
      for(const btn of actions.querySelectorAll("[data-action]")) {
        const symbol={batch_open_folder:"review-folder",batch_remove:"i-x"}[btn.dataset.action];
        if(symbol)reviewIconButton(btn,icon,symbol,btn.textContent);
      }
    });
    syncSettings();
  }
  launcherRuntime.reviewBatch={render,apply,readiness,validate:()=>!selection.error};
  launcherRuntime.reviewQueueRefresh();

  const emit=event=>launcherRuntime.onBackendEvent(event);
  const samples=[...reviewQueueMedia.keys()],choose=api.choose_file;
  api.choose_file=async request=>{
    if(request.kind!=="media" || !request.multiple)return choose(request);
    const queued=[...queue.querySelectorAll(".batch-file-name")].map(n=>n.textContent);
    const paths=samples.filter(path=>!queued.includes(path.split("\\").at(-1))).slice(0,3);
    return {ok:true,paths:paths.length?paths:samples.slice(0,1)};
  };
  let timer;
  api.start_batch_transcription=async ({items,settings})=>{
    clearTimeout(timer);
    emit({type:"batchStarted",total:items.length});
    let index=0;
    phase=0;
    const advance=()=>{
      const {id,mediaPath}=items[index];
      if(++phase<=5) {
        emit({type:"batchItem",itemId:id,status:"running"});
      } else {
        const base=mediaPath.replace(/\.[^.]+$/,"");
        const result={srtPath:base+".srt"};
        if(!settings.batchSrtOnly)result.jsonPath=base+".mosp";
        emit({type:"batchItem",itemId:id,status:"done",result});
        phase=0;
        if(++index===items.length){emit({type:"batchDone"});return;}
      }
      timer=setTimeout(advance,phase?1000:320);
    };
    advance();
    return {ok:true};
  };
  api.cancel_batch_transcription=async ()=>{
    clearTimeout(timer);
    emit({type:"batchDone",cancelled:true});
    return {ok:true};
  };
  const scene=window.reviewOptions.scene;
  if(["batch","queue"].includes(scene)) {
    launcherRuntime.addBatchPaths(samples.slice(0,3));
    if(scene==="queue") {
      emit({type:"batchStarted",total:3});
      emit({type:"batchItem",itemId:"batch-1",status:"done",result:{srtPath:samples[0].replace(/\.mp4$/,".srt")}});
      emit({type:"batchItem",itemId:"batch-2",status:"running"});
    }
  }
}
