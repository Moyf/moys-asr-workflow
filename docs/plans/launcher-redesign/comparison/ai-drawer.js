  // 在自动后处理的作用域内复用同一套供应商配置、验证结果和步骤绑定。
  const reviewApi = (() => {
    const prompt = document.createElement("div");
    prompt.id = "reviewApiPrompt";
    prompt.popover = "auto";
    prompt.setAttribute("role","group");
    prompt.innerHTML = '需要先 <button type="button" class="inline-link">配置并验证 API</button>';
    const sheet = document.createElement("dialog");
    sheet.id = "reviewApiSheet";
    sheet.setAttribute("aria-labelledby","reviewApiTitle");
    sheet.innerHTML = '<header class="postprocess-sheet-head"><div><p class="hint"></p><h2 id="reviewApiTitle">API KEY 设置</h2></div>'+
      '<button type="button" class="ghost small" aria-label="关闭">×</button></header>'+
      '<div class="postprocess-sheet-body"></div>'+
      '<footer class="postprocess-sheet-foot"><span class="hint"></span><button class="ghost" type="button">取消</button></footer>';
    document.body.append(prompt,sheet);
    const content = sheet.querySelector(".postprocess-sheet-body");
    const form = $("llmSettingsSection");
    const home = document.createComment("AI 模型设置");
    form.before(home);
    const sample = document.createElement("div");
    sample.className = "review-api-example hint";
    sample.innerHTML = '离线演示，请勿输入真实密钥。<button class="inline-link" type="button">填入示例密钥</button>';
    sample.querySelector("button").onclick = () => {
      $("llmApiKey").value = "maw-review-ai-demo";
      $("llmApiKey").dispatchEvent(new Event("input",{bubbles:true}));
      $("testLlmConnection").focus();
    };
    let request, step, anchor, focusId;
    function position(){
      if (!prompt.matches(":popover-open")) return;
      const r=anchor.getBoundingClientRect(), w=prompt.offsetWidth, h=prompt.offsetHeight;
      const clip=anchor.closest(".shell-scroll")?.getBoundingClientRect();
      if(!r.width || r.bottom<(clip?.top??0) || r.top>(clip?.bottom??innerHeight))return prompt.hidePopover();
      const center=r.left+r.width/2;
      const left=Math.max(8,Math.min(center-w/2,innerWidth-w-8));
      const below=r.top<h+20;
      prompt.classList.toggle("below",below);
      prompt.style.left=left+"px";
      prompt.style.top=(below?r.bottom+12:r.top-h-12)+"px";
      prompt.style.setProperty("--tip",Math.max(14,Math.min(w-14,center-left))+"px");
    }
    function abandon(){
      if(request===pendingAutoStepRequest) cancelPendingAutoStep();
      request=null;
    }
    prompt.addEventListener("beforetoggle",event=>{
      if(event.newState!=="closed") return;
      anchor.removeAttribute("aria-expanded");
      anchor.removeAttribute("aria-controls");
      if(!sheet.open)abandon();
    });
    window.addEventListener("resize",position);
    document.addEventListener("scroll",position,true);
    window.addEventListener("mawpagechange",()=>{
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      if(sheet.open)sheet.close();
    });
    prompt.addEventListener("keydown",event=>{
      if(event.key==="Escape"){
        event.preventDefault(); event.stopPropagation();
        prompt.hidePopover(); anchor.focus({preventScroll:true});
      }
    });
    function offer(id,field){
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      step=id;
      request=pendingAutoStepRequest;
      focusId=field;
      anchor=$("postprocessSheet").classList.contains("open")?$("postprocessSheetEnabled"):$(AUTO_STEP_CHECKBOXES[id]);
      const box=anchor.closest(".shell-scroll")?.getBoundingClientRect(), rect=anchor.getBoundingClientRect();
      if(box && (rect.bottom>box.bottom || rect.top<box.top+60))anchor.scrollIntoView({block:"center",behavior:"instant"});
      anchor.setAttribute("aria-controls",prompt.id);
      anchor.setAttribute("aria-expanded","true");
      prompt.setAttribute("aria-label",autoStepLabel(id));
      prompt.showPopover();
      position();
      prompt.querySelector("button").focus({preventScroll:true});
    }
    prompt.querySelector("button").onclick=()=>{
      if(request!==pendingAutoStepRequest)return prompt.hidePopover();
      sheet.querySelector("header p").textContent="自动后处理 · "+autoStepLabel(step);
      sheet.querySelector("footer span").textContent="验证通过后继续配置「"+autoStepLabel(step)+"」。";
      clearSettingsErrors();
      setSettingsSaveStatus("");
      content.append(form);
      $("llmTestCostHint").before(sample);
      sheet.showModal();
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      content.scrollTop=0;
      $(focusId).focus({preventScroll:true});
      $(focusId).scrollIntoView({block:"nearest"});
    };
    sheet.querySelector("header button").onclick=sheet.querySelector("footer button").onclick=()=>sheet.close();
    sheet.addEventListener("click",event=>{
      if(event.target===sheet && event.clientX>=sheet.getBoundingClientRect().right)sheet.close();
    });
    sheet.addEventListener("keydown",event=>{
      if(event.key==="Escape" || event.key==="Tab")event.stopPropagation();
    });
    sheet.addEventListener("beforetoggle",event=>{
      if(event.newState!=="closed")return;
      // A delayed demo response must not validate a cancelled or reopened drawer.
      llmSettingsRequest++;
      if(sheet.returnValue!=="verified")abandon();
    });
    sheet.addEventListener("close",async ()=>{
      const completed=sheet.returnValue==="verified";
      sheet.returnValue="";
      const id=step, trigger=anchor;
      await Promise.allSettled(sheet.getAnimations().map(a=>a.finished));
      if(sheet.open || step!==id)return;
      sample.remove();
      home.after(form);
      if(launcherRuntime.getActivePage()!=="transcribe")return;
      trigger.focus({preventScroll:true});
      if(completed && !$("postprocessSheet").classList.contains("open"))openAutoStep(id);
    });
    function verified(token){
      if(!sheet.open || !token || token!==request || !autoLlmReady(stepProviderId(step)))return;
      request=null;
      sheet.close("verified");
    }
    return {offer,verified};
  })();
