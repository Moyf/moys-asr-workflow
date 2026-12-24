  const revised = () => document.documentElement.classList.contains("revised");
  const toolbox = $("navToolbox"), ai = document.createElement("button");
  ai.type="button"; ai.id="navAI"; ai.className="nav-item";
  ai.innerHTML='<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M10 5C11.3 10.7 12.3 11.7 18 13C12.3 14.3 11.3 15.3 10 21C8.7 15.3 7.7 14.3 2 13C7.7 11.7 8.7 10.7 10 5Z"/>'+
    '<path d="M19 2v6m-3-3h6"/></svg><span data-i18n="workspace_nav_ai"></span>';
  ai.setAttribute("data-tooltip-on-focus","");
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
    ai.classList.toggle("hidden",!split);
    ai.dataset.title=ai.querySelector("span").textContent=tr("workspace_nav_ai");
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
