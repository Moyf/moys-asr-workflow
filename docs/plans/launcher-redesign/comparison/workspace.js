  const revised = () => document.documentElement.classList.contains("revised");
  const toolbox = $("navToolbox"), ai = document.createElement("button");
  ai.type="button"; ai.id="navAI"; ai.className="nav-item";
  ai.innerHTML='<svg class="i" aria-hidden="true"><use href="#i-spark"></use></svg><span data-i18n="redesign_ai_group"></span>';
  toolbox.after(ai);
  let lastTool = $("toolboxMatchTab"), lastAI = $("toolboxProofreadTab");
  function highlight(){
    const active = !$("pageToolbox").classList.contains("hidden");
    const split = revised() && currentTool==="llm";
    for (const item of [ai,toolbox]){
      const selected = active && (item===ai)===split;
      item.classList.toggle("active",selected);
      if(selected)item.setAttribute("aria-current","page");else item.removeAttribute("aria-current");
    }
  }
  ai.onclick=()=>{
    const target=lastAI;
    launcherRuntime.openToolbox();
    target.click();
    highlight();
  };
  toolbox.addEventListener("click",()=>{
    if(revised()&&currentTool==="llm"){
      const target=lastTool.matches(":disabled,.hidden")
        ?nav.querySelector('.toolbox-tab:not([data-tool="llm"],.hidden,:disabled)'):lastTool;
      target?.click();
    }
    highlight();
  });
  window.addEventListener("mawpagechange",highlight);
  const recording=$("toolboxRecordingInputMode"),buttons=document.createElement("div");
  buttons.className="choices";buttons.setAttribute("role","group");
  for(const option of recording.options){
    const b=document.createElement("button");b.type="button";
    b.onclick=()=>{recording.value=option.value;recording.dispatchEvent(new Event("change",{bubbles:true}));syncRecording()};
    buttons.append(b);
  }
  recording.after(buttons);
  function syncRecording(){
    buttons.setAttribute("aria-label",recording.labels[0].textContent);
    Array.from(buttons.children).forEach((b,i)=>{
      b.textContent=recording.options[i].textContent;b.disabled=recording.disabled;
      b.setAttribute("aria-pressed",String(i===recording.selectedIndex));
    });
  }
  recording.addEventListener("change",syncRecording);
  new MutationObserver(syncRecording).observe(recording,{attributes:true,attributeFilter:["disabled"]});
  const row=$("toolHeading").parentElement;
  row.classList.add("workspace-title");
  function renderWorkspace(){
    const split=revised(), llm=currentTool==="llm";
    const current=nav.querySelector(".toolbox-tab.active");
    if(current&&!currentStep){if(llm)lastAI=current;else lastTool=current}
    ai.classList.toggle("hidden",!split);ai.querySelector("span").textContent=tr("redesign_ai_group");
    nav.querySelectorAll("h3,.toolbox-tab").forEach(el=>{
      const isAI=el.dataset.tool==="llm"||el.dataset.i18n==="redesign_ai_group";
      el.classList.toggle("off-workspace",split&&isAI!==llm);
    });
    document.querySelector(".toolbox-compare-row").classList.toggle("hidden",split&&llm);
    legend.classList.toggle("hidden",split);
    if(split){
      row.append(footer);
      const note=tr("redesign_auto_available");
      footer.dataset.title=note;
      pinToggle.dataset.title=note;pinToggle.setAttribute("data-tooltip-on-focus","");
      footer.querySelector("span").textContent=tr("auto_postprocess_title");
    }else{
      delete footer.dataset.title;delete pinToggle.dataset.title;
      pinToggle.removeAttribute("data-tooltip-on-focus");
    }
    nav.setAttribute("aria-label",tr(split&&llm?"redesign_ai_group":"toolbox_title"));
    $("pageToolbox").setAttribute("aria-labelledby",split&&llm?"navAI":"toolboxTitle");
    recording.classList.toggle("hidden",split);buttons.classList.toggle("hidden",!split);
    document.querySelectorAll("#pageToolbox .segmented").forEach(el=>el.classList.toggle("choices",split));
    renderControls(split && !currentStep,llm);syncRecording();highlight();
  }
  const compactNav=window.matchMedia("(max-width:660px)");
  const navOrientation=()=>nav.setAttribute("aria-orientation",revised() && compactNav.matches?"horizontal":"vertical");
  compactNav.addEventListener("change",navOrientation);
  window.addEventListener("reviewchange",navOrientation);
  navOrientation();
  window.addEventListener("reviewchange",refresh);
