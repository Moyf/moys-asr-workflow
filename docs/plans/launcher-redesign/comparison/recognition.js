// Review-only storage. The same preset fields, list, preview and actions as the Launcher.
const reviewPresets=new Map();
function reviewModel(){
  const short=id=>$(id).selectedOptions[0]?.text.split("（")[0];
  const custom=isCustomOpenAiModel()?$("openaiModel").value.trim():"";
  const label=[...new Set([short("provider"),custom||short("model")])].join(" · ");
  return {providerId:$("provider").value,modelId:$("model").value,custom,label};
}
function matchesReviewModel(binding){
  const current=reviewModel();
  return binding.providerId===current.providerId && binding.modelId===current.modelId && binding.custom===current.custom;
}
function reviewPresetChanged() {
  const binding=reviewPresets.get(currentAsrPreset.name)?.binding;
  return currentAsrPreset.snapshot && ((binding && !matchesReviewModel(binding)) ||
    stablePresetString(collectAsrPreset()) !== stablePresetString(currentAsrPreset.snapshot));
}
function confirmReviewPresetChange() {
  return !reviewPresetChanged() || confirmAction("「"+currentAsrPreset.name+"」有尚未保存的修改。继续应用预设会丢弃这些修改。");
}
function openReviewSaveAs() {
  const dialog = $("reviewSaveDialog");
  dialog.querySelector("textarea").value="";
  $("reviewPresetName").value="";
  $("reviewPresetName").setCustomValidity("");
  $("reviewBind").checked=true;
  dialog.querySelector("small").textContent=reviewModel().label;
  dialog.showModal();
  $("reviewPresetName").focus();
}
function setupReviewOptions(make) {
  const group=$("generateKeyframesField").closest(".adv-group");
  group.classList.add("review-output");
  const grid=group.querySelector(".misc-options-grid");
  const preview=$("generateThumbnailsField");
  const test=make("div","");
  test.id="testRunField";
  test.append($("testRun").closest("label"),make("p",""));
  test.querySelector("p").className="hint";
  for(const field of [preview,test]){
    const input=field.querySelector("input");
    const label=field.querySelector("label");
    const copy=make("div","");
    copy.className="misc-option-copy";
    label.className="misc-option-label";
    field.classList.remove("field");
    field.classList.add("misc-option");
    input.classList.add("auto-head-switch");
    copy.append(label,field.querySelector(".hint"));
    field.append(copy,input);
  }
  group.querySelector("h3").remove();
  const tests=make("div","");
  tests.className="misc-options-grid";
  grid.setAttribute("role","group");
  grid.setAttribute("aria-label","选项");
  tests.setAttribute("role","group");
  tests.setAttribute("aria-label","测试");
  const speaker=$("speakerColorsField");
  grid.append($("generateKeyframesField"),preview,$("generateSpectralField"),speaker);
  tests.append(test,$("debugRawField"));
  grid.after(tests);
  for(const [id,title,detail] of [
    ["generateKeyframes","生成缩略图","在编辑器时间轴上预览视频画面。"],
    ["generateThumbnails","高精度预览","预先生成更多画面，关闭后按需补帧。"],
    ["generateSpectral","生成频谱数据","额外计算频谱，耗时更长、文件更大。"],
    ["speakerColors","按说话人配色","在编辑器里为不同说话人着色，最多 5 种。"],
    ["testRun","快速测试","只转写媒体的前2分钟，适合快速验证模型是否有效。"],
    ["debugRaw","调试模式","保留识别到的原始文件，适合排查问题。"]
  ]){
    const field=$(id+"Field");
    const name=field.querySelector("label span");
    const hint=field.querySelector(".hint");
    for(const node of [name,hint]) node.removeAttribute("data-i18n");
    name.textContent=title;
    hint.textContent=detail;
    hint.id=id+"ReviewHint";
    $(id).setAttribute("aria-describedby",hint.id);
    const caption=field.querySelector("label");
    caption.removeAttribute("data-title");
    caption.removeAttribute("data-i18n-title");
    const input=$(id);
    field.addEventListener("click",event=>{
      if(event.target.closest("input,label,button,a,select,textarea") || input.disabled) return;
      input.click();
    });
  }
  const reason="当前模型不支持区分说话人，无法按说话人配色。";
  speaker.setAttribute("role","group");
  speaker.setAttribute("data-tooltip-on-focus","");
  return ()=>{
    const unsupported=!selectedModel().supportsSpeaker;
    speaker.classList.remove("hidden");
    $("speakerColors").disabled=unsupported || $("generateSpectral").disabled;
    if(unsupported){
      speaker.dataset.title=reason;
      speaker.setAttribute("aria-label",reason);
      speaker.tabIndex=0;
    }else{
      delete speaker.dataset.title;
      speaker.removeAttribute("aria-label");
      speaker.removeAttribute("tabindex");
    }
    const audioOnly=$("generateKeyframes").disabled;
    $("generateKeyframesReviewHint").textContent=audioOnly?"音频文件无需生成画面预览。":"在编辑器时间轴上预览视频画面。";
    preview.hidden=audioOnly;
  };
}
function setupReviewRecognition({make,button,icon}) {
  const syncOutput=setupReviewOptions(make);
  const base = collectAsrPreset();
  const presets = reviewPresets;
  function storePreset(name,description,options,binding=null) {
    presets.set(name,{name,description,binding,options:copyPresetOptions(options),modified:Math.floor(Date.now()/1000),valid:true});
    return {ok:true,name};
  }
  storePreset("口播默认","自动识别语言，使用默认断句设置。",base);
  storePreset("术语访谈","为技术访谈加入 3 个常用热词。",{...base,qwenAudioHotwordsMode:"text",qwenAudioHotwords:"Obsidian\nGodot\nMAW"},reviewModel());
  storePreset("两分钟试转","只转写开头两分钟，检查识别效果。",{...base,testRun:true});
  state.config.asrPresetRootConfigured = true;
  api.asr_preset_library = async () => ({ok:true,items:[...presets.values()]});
  api.recognition_presets = async ({action,name,newName,description,options,suffix,binding}) => {
    const item = presets.get(name);
    const exists = value => [...presets.keys()].some(key=>key.toLowerCase()===value.toLowerCase() && (action==="create" || key!==name));
    if (action!=="create" && !item) return {ok:false,detail:"preset not found"};
    switch (action) {
      case "load":
        if (item.binding && !activateBinding(item.binding)) return {ok:false,detail:"绑定的模型不可用，请在管理中重新绑定。"};
        return {ok:true,name,options:copyPresetOptions(item.options)};
      case "preview": return {ok:true,name,options:copyPresetOptions(item.options)};
      case "delete": presets.delete(name); return {ok:true};
      case "copy": {
        const stem = name+" "+suffix.trim();
        let copy = stem;
        for(let i=2;exists(copy);i++) copy=stem+" "+i;
        return storePreset(copy,item.description,item.options,item.binding);
      }
      case "update": return storePreset(name,item.description,options,item.binding?reviewModel():null);
      case "create": case "save_info": {
        const target = newName ?? name;
        if (!target.trim() || /[\\/:*?"<>|]/.test(target)) return {ok:false,detail:"preset name contains invalid characters"};
        if (exists(target)) return {ok:false,detail:"name already exists"};
        if (newName && name!==newName) presets.delete(name);
        return storePreset(target,description,options ?? item.options,binding ?? item?.binding);
      }
      default: return {ok:false,detail:"未知的预设操作"};
    }
  };
  const head = make("div","");
  head.className="review-title";
  $("settingsTitle").before(head);
  const group=make("div","");
  group.className="review-preset-controls";
  const choices=button("");
  choices.id="reviewPresetChoice";
  choices.className="";
  const currentName=make("span","");
  const dirty=make("span","");
  dirty.className="review-dirty";
  choices.append(currentName,dirty);
  const manage=$("manageAsrPresets");
  delete manage.dataset.i18n;
  manage.textContent="管理";
  manage.setAttribute("aria-label","管理识别预设");
  const update=$("updateCurrentAsrPreset");
  const saveAs=button("另存为");
  const menu=make("div","");
  menu.id="reviewPresetMenu";
  menu.popover="auto";
  menu.setAttribute("role","group");
  menu.setAttribute("aria-label","识别预设");
  choices.popoverTargetElement=menu;
  const list=make("div","");
  menu.append(list,update,saveAs);
  group.append(choices,manage,menu);
  menu.addEventListener("beforetoggle",event=>{
    if(event.newState!=="open")return;
    list.replaceChildren();
    for(const name of [...presets.keys(),""]){
      const item=button(name||"不使用预设");
      item.setAttribute("aria-pressed",String(name===currentAsrPreset.name));
      item.onclick=()=>{if(name!==currentAsrPreset.name)void switchPreset(name);};
      list.append(item);
    }
    const rect=choices.getBoundingClientRect();
    const above=innerHeight-rect.bottom<240 && rect.top>innerHeight-rect.bottom;
    menu.style.right=Math.max(8,innerWidth-rect.right)+"px";
    menu.style.top=above?"auto":rect.bottom+8+"px";
    menu.style.bottom=above?innerHeight-rect.top+8+"px":"auto";
    menu.style.maxHeight=(above?rect.top:innerHeight-rect.bottom)-16+"px";
  });
  menu.addEventListener("click",event=>{
    if(event.target.closest("button")){menu.hidePopover();choices.focus();}
  },true);
  menu.addEventListener("keydown",event=>{
    if(!["ArrowDown","ArrowUp"].includes(event.key))return;
    event.preventDefault();
    const items=[...menu.querySelectorAll("button")].filter(item=>item.offsetHeight);
    const index=items.indexOf(document.activeElement);
    items[(index+(event.key==="ArrowDown"?1:-1)+items.length)%items.length].focus();
  });
  menu.addEventListener("toggle",()=>{
    if(menu.matches(":popover-open"))list.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  });
  saveAs.onclick=openReviewSaveAs;
  head.append($("settingsTitle"),group);
  $("recognitionSettingsBody").querySelector(".advanced-preset-actions").hidden=true;
  const status=$("asrPresetStatus");
  head.after(status);
  let statusTimer;
  new MutationObserver(()=>{
    clearTimeout(statusTimer);
    if(status.textContent) statusTimer=setTimeout(()=>showAsrPresetStatus(""),3000);
  }).observe(status,{childList:true});
  async function switchPreset(name){
    if (!name) {clearCurrentAsrPreset();return;}
    if (!await confirmReviewPresetChange()) return;
    const result=await api.recognition_presets({action:"load",name});
    if (!result.ok) {showAsrPresetStatus(result.detail);return;}
    const options=result.options;
    applyAsrPreset(options);
    setCurrentAsrPreset(name,options);
    showAsrPresetStatus("");
  }
  if (["ready","running","postprocess","done","sheet"].includes(window.reviewOptions.scene)) setCurrentAsrPreset("口播默认",base);

  const modal=$("asrPresetModal");
  const hint=make("p","绑定模型的预设会同时切换识别服务和模型。密钥由各服务单独管理。");
  hint.className="hint review-preset-scope";
  modal.querySelector(".modal-header").after(hint);
  modal.querySelector(".asr-preset-root-hint").hidden=true;
  modal.querySelector("footer").append(make("span","演示预设仅保留在本次场景中。"));
  $("refreshAsrPresets").hidden=true;
  $("saveAsrPreset").className="ghost";
  $("loadAsrPreset").className="primary";
  $("loadAsrPreset").removeAttribute("data-i18n");
  $("loadAsrPreset").textContent="应用预设";
  $("asrPresetSearch").after($("saveAsrPreset"));
  modal.querySelector(".asr-preset-modal-actions").append($("loadAsrPreset"));
  $("asrPresetDescription").rows=2;
  $("asrPresetDescription").after(make("small","名称和描述在离开输入框时自动保存。"));
  const bindingRow=make("div","");
  bindingRow.className="review-binding";
  const bindingName=make("span","");
  const bind=button("绑定当前模型");
  const unbind=button("解除绑定");
  bindingRow.append(bindingName,bind,unbind);
  $("asrPresetModifiedDate").before(bindingRow);
  function renderBinding(){
    const item=selectedAsrPreset();
    bindingRow.hidden=!item;
    if(!item)return;
    bindingName.textContent=item.binding?"已绑定 · "+item.binding.label:"跟随当前模型";
    bind.hidden=!!item.binding && matchesReviewModel(item.binding);
    bind.textContent=item.binding?"改绑当前模型":"绑定当前模型";
    bind.title=reviewModel().label;
    unbind.hidden=!item.binding;
  }
  function changeBinding(value){
    const item=selectedAsrPreset();
    if(!item)return;
    storePreset(item.name,item.description,item.options,value);
    presetManager.items=[...presets.values()];
    renderAsrPresetList();
    setPresetManagerStatus(value?"已绑定 "+value.label:"已解除模型绑定");
    syncPreset();
  }
  bind.onclick=()=>changeBinding(reviewModel());
  unbind.onclick=()=>changeBinding(null);
  new MutationObserver(renderBinding).observe($("asrPresetList"),{childList:true});
  const dialog=make("dialog","");
  dialog.id="reviewSaveDialog";
  dialog.setAttribute("aria-labelledby","reviewSaveTitle");
  dialog.innerHTML='<h2 id="reviewSaveTitle">存为新预设</h2><p class="hint">保存当前识别参数，密钥始终由服务单独管理。</p>'+
    '<label>预设名称<input id="reviewPresetName" maxlength="120" required autocomplete="off"></label>'+
    '<label>描述<textarea rows="2" maxlength="2000" placeholder="可选，说明适用场景"></textarea></label>'+
    '<label class="review-bind"><input id="reviewBind" type="checkbox">绑定识别模型<small></small></label>'+
    '<footer><button class="ghost" type="button">取消</button><button type="button" class="primary">保存并使用</button></footer>';
  document.body.append(dialog);
  const name=$("reviewPresetName");
  name.oninput=()=>name.setCustomValidity("");
  dialog.querySelector(".ghost").onclick=()=>dialog.close();
  const save=dialog.querySelector(".primary");
  name.onkeydown=event=>{
    if (event.key!=="Enter" || event.isComposing) return;
    event.preventDefault();
    save.click();
  };
  save.onclick=async ()=>{
    if (!name.reportValidity()) return;
    const options=collectAsrPreset();
    const result=await api.recognition_presets({action:"create",name:name.value.trim(),description:dialog.querySelector("textarea").value,options,
      binding:$("reviewBind").checked?reviewModel():null});
    if (!result.ok) {name.setCustomValidity(localizedPresetError(result.detail));name.reportValidity();return;}
    dialog.close();
    setCurrentAsrPreset(result.name,options);
    if (!modal.classList.contains("hidden")) {
      $("asrPresetSearch").value="";
      await refreshAsrPresetLibrary({keepSelection:false});
      selectAsrPreset(result.name);
      setPresetManagerStatus("已保存并使用「"+result.name+"」");
    } else showAsrPresetStatus("已保存并使用「"+result.name+"」");
  };
  const body=$("recognitionSettingsBody");
  const row=body.querySelector(".provider-row");
  $("advancedCard").before($("advancedOptionsGrid"));
  $("advancedCard").hidden=true;
  const expand=$("recognitionExpand");
  const summary=$("recognitionSummary");
  const modelRow=summary.parentElement;
  const taskRow=make("div","");
  taskRow.className="review-task-row review-disclosure";
  const overview=make("span","");
  overview.className="review-task-overview";
  const modelTitle=make("strong","转写模型");
  const taskTitle=make("strong","转写配置");
  modelRow.prepend(modelTitle);
  modelRow.classList.add("review-model-row");
  modelRow.after(taskRow);
  taskRow.append(taskTitle,overview,expand);
  taskRow.addEventListener("click",event=>{
    if(event.target.closest("button,a,select,input,label")) return;
    expand.click();
  });
  expand.setAttribute("aria-controls",body.id);
  expand.setAttribute("aria-label","转写配置");
  const keyLink=button("配置");
  keyLink.id="reviewKeyLink";
  keyLink.setAttribute("aria-label","配置转写模型");
  keyLink.setAttribute("aria-haspopup","dialog");
  keyLink.setAttribute("aria-controls","reviewModelSheet");
  modelRow.append(keyLink);
  const sheet=make("dialog","");
  sheet.id="reviewModelSheet";
  sheet.setAttribute("aria-labelledby","reviewModelTitle");
  sheet.innerHTML='<header class="postprocess-sheet-head"><div><p class="hint">识别设置 · 转写服务</p><h2 id="reviewModelTitle">配置转写模型</h2></div>'+
    '<button type="button" class="ghost small" aria-label="关闭">×</button></header>'+
    '<div class="postprocess-sheet-main"><nav class="postprocess-step-rail" aria-label="识别方式"></nav>'+
    '<div class="postprocess-sheet-body"><h3></h3></div></div>'+
    '<footer class="postprocess-sheet-foot"><span class="hint">切换模型立即生效，密钥需单独保存。</span><button class="primary" type="button">完成</button></footer>';
  document.body.append(sheet);
  const rail=sheet.querySelector("nav");
  const pane=sheet.querySelector(".postprocess-sheet-body");
  const picker=$("provider");
  function setupKeyControl(input){
    const control=make("div","");
    control.className="review-key-input";
    input.before(control);
    input.spellcheck=false;
    const mask=make("span","sk-••••••••••••••••demo");
    mask.setAttribute("aria-hidden","true");
    const reveal=button("");
    reveal.className="review-key-visibility";
    reveal.setAttribute("aria-controls",input.id);
    reveal.append(icon("i-eye"));
    control.append(icon("review-key"),input,mask,reveal);
    function setVisible(visible){
      input.type=visible?"text":"password";
      const action=visible?"隐藏 API Key":"显示 API Key";
      reveal.setAttribute("aria-label",action);
      reveal.dataset.title=action;
    }
    function refresh(){
      if(!input.placeholder)input.placeholder="粘贴 API Key";
      mask.hidden=input.value!==reviewDemoKey;
      reveal.disabled=input.disabled || !input.value;
      if(reveal.disabled && input.type==="text")setVisible(false);
    }
    reveal.onclick=()=>setVisible(input.type==="password");
    reveal.onmousedown=event=>{
      if(document.activeElement===input)event.preventDefault();
    };
    input.addEventListener("input",refresh);
    // 供应商切换时，异步载入密钥会重设 placeholder，不会触发 input。
    new MutationObserver(refresh).observe(input,{attributeFilter:["disabled","placeholder"]});
    setVisible(false);
    refresh();
    return {hide:()=>setVisible(false),refresh};
  }
  const keyInput=$("apiKey");
  const asrKey=setupKeyControl(keyInput);
  const llmKey=setupKeyControl($("llmApiKey"));
  $("reviewApiSheet").addEventListener("beforetoggle",event=>{
    if(event.newState==="closed")llmKey.hide();
  });
  $("llmProvider").addEventListener("change",llmKey.hide);
  $("llmModel").addEventListener("input",llmKey.hide);
  $("llmModelOptions").addEventListener("click",llmKey.hide);
  window.addEventListener("mawpagechange",llmKey.hide);
  new MutationObserver(()=>{
    if($("settingsLlmPanel").classList.contains("hidden"))llmKey.hide();
  }).observe($("settingsLlmPanel"),{attributeFilter:["class"]});
  sheet.addEventListener("beforetoggle",event=>{
    if(event.newState==="closed")asrKey.hide();
  });
  const sampleKey=button("填入示例密钥");
  const keyHint=make("p","离线演示，请勿输入真实密钥。");
  keyHint.className="hint review-key-demo";
  keyHint.append(sampleKey);
  $("apiKeyField").querySelector(".key-row").after(keyHint);
  sampleKey.onclick=()=>{
    asrKey.hide();
    keyInput.value=reviewDemoKey;
    keyInput.dispatchEvent(new Event("input",{bubbles:true}));
    $("testSaveSettings").focus();
  };
  $("keyStatus").hidden=true;
  new MutationObserver(()=>launcherWorkflow.refresh()).observe($("keyStatus"),{childList:true});
  const tabs=make("div","");
  tabs.className="review-model-tabs";
  const serviceTab=button("模型配置");
  const termsTab=button("热词与提示");
  const connection=make("div","");
  const context=make("div","");
  connection.className="review-connection";
  context.className="review-context";
  tabs.append(serviceTab,termsTab);
  pane.append(tabs,connection,context);
  connection.append(row,$("providerNote"),$("modelField"),$("customAsrFields"),$("languageGroup"),$("apiKeyField"),
    $("localRuntimeCheckField"),$("localModelSettingsEntry"),$("advancedParamsGroup"));
  const sections=[
    ["qwenAudioOptions","热词与提示"],["sonioxContextOptions","上下文与术语"],
    ["openaiAdvancedOptions","提示词与关键词"],["mossAdvancedOptions","热词"]
  ];
  for(const [id] of sections) context.append($(id));
  $("qwenAudioContextField").before($("qwenAudioHotwordsSection"));
  $("customAsrFields").after($("openaiDiarizationField"));
  const shown=id=>!$(id).classList.contains("hidden");
  function contextName(){
    const section=sections.find(([id])=>shown(id));
    if (!section) return "";
    if(section[0]==="openaiAdvancedOptions"){
      if(!shown("openaiPromptField") && !shown("openaiKeywordsField"))return "";
      if(!shown("openaiKeywordsField"))return "提示词";
      if(!shown("openaiPromptField"))return "关键词";
    }
    if(section[0]==="qwenAudioOptions" && !shown("qwenAudioHotwordsSection")) return "提示词";
    return section[1];
  }
  function showContext(requested){
    asrKey.hide();
    const name=contextName();
    const showing=!!(requested && name);
    tabs.hidden=!name;
    termsTab.textContent=name;
    serviceTab.setAttribute("aria-pressed",String(!showing));
    termsTab.setAttribute("aria-pressed",String(showing));
    connection.hidden=showing;
    context.hidden=!showing;
    sheet.querySelector("footer span").textContent=showing
      ?"修改用于本次转写。更新预设后可重复使用。"
      :provider().requiresApiKey===false || isLocalProvider()
        ?"切换模型立即生效。":"切换模型立即生效，密钥需单独保存。";
    pane.scrollTop=0;
  }
  serviceTab.onclick=()=>showContext(false);
  termsTab.onclick=()=>showContext(true);
  $("advancedParamsGroup").querySelector("h3").textContent="本地运行";
  const models=new Map();
  function activateBinding(binding){
    const {providerId,modelId,custom}=binding;
    const service=state.config.providers.find(item=>item.id===providerId);
    const entry=[...rail.children].find(item=>item.dataset.provider===providerId);
    if(!entry || picker.disabled || !service?.models.some(model=>model.id===modelId))return false;
    if(picker.value!==providerId) entry.click();
    if($("model").value!==modelId){
      $("model").value=modelId;
      $("model").dispatchEvent(new Event("change",{bubbles:true}));
    }
    if(isCustomOpenAiModel()){
      $("openaiModel").value=custom;
      $("openaiModel").dispatchEvent(new Event("input",{bubbles:true}));
    }
    return true;
  }
  for(const option of picker.options){
    if(option.disabled)continue;
    const item=button(option.text.split("（")[0].replace("OpenAI 格式通用接口","OpenAI 兼容"));
    item.dataset.provider=option.value;
    item.className="";
    item.onclick=()=>{
      item.scrollIntoView({block:"nearest",inline:"nearest"});
      if(picker.value===option.value)return;
      models.set(picker.value,$("model").value);
      picker.value=option.value;
      picker.dispatchEvent(new Event("change",{bubbles:true}));
      const previous=models.get(picker.value);
      if(previous && [...$("model").options].some(model=>model.value===previous)){
        $("model").value=previous;
        $("model").dispatchEvent(new Event("change",{bubbles:true}));
      }
      pane.scrollTop=0;
    };
    rail.append(item);
  }
  new MutationObserver(()=>{
    rail.inert=picker.disabled;
    sampleKey.disabled=keyInput.disabled;
  }).observe(picker,{attributes:true,attributeFilter:["disabled"]});
  function syncSheet(){
    const current=picker.value;
    for(const item of rail.children){
      item.classList.toggle("active",item.dataset.provider===current);
      item.setAttribute("aria-pressed",String(item.dataset.provider===current));
    }
    pane.querySelector("h3").textContent=picker.selectedOptions[0]?.text||"识别方式";
    $("advancedParamsGroup").querySelector("h3").hidden=!isLocalProvider();
    showContext(false);
    launcherWorkflow.refresh();
  }
  picker.addEventListener("change",syncSheet);
  $("model").addEventListener("change",syncSheet);
  function openSheet(editContext){
    syncSheet();
    showContext(editContext);
    sheet.showModal();
    pane.scrollTop=0;
    const focusKey=!editContext && summary.dataset.keyState==="missing";
    const active=rail.querySelector(".active");
    active.scrollIntoView({block:"nearest",inline:"nearest"});
    (editContext?termsTab:focusKey?$("apiKey"):active).focus({preventScroll:true});
    if(focusKey)$("apiKey").scrollIntoView({block:"nearest"});
  }
  keyLink.onclick=()=>openSheet(false);
  sheet.querySelector("header button").onclick=sheet.querySelector("footer button").onclick=()=>sheet.close();
  sheet.addEventListener("click",event=>{if(event.target===sheet && event.clientX>=sheet.getBoundingClientRect().right)sheet.close();});
  sheet.addEventListener("close",()=>launcherWorkflow.refresh());
  for (const id of ["openLocalRuntimeSettings","openLocalModelSettings","openDashscopeRegionSettings","openLanguageSettings"]) {
    $(id)?.addEventListener("click",()=>sheet.close(),true);
  }
  syncSheet();
  if ($("apiKey").value) {
    provider().apiKey=$("apiKey").value;
    provider().maskedApiKey="••••demo";
    renderKeyStatus();
  }
  if (window.reviewOptions.open==="models") requestAnimationFrame(()=>keyLink.click());
  if (window.reviewOptions.open==="terms") requestAnimationFrame(()=>openSheet(true));
  if (window.reviewOptions.open==="presets") {
    requestAnimationFrame(()=>manage.click());
    // 直达时若浏览器阻止搜索框自动聚焦，第一次按键仍由预设窗口处理。
    document.addEventListener("keydown",event=>{
      if (event.target!==document.body || modal.classList.contains("hidden"))return;
      if (event.key==="Escape") {event.preventDefault();closeAsrPresetManager();}
      if (event.key==="Tab") {event.preventDefault();$("asrPresetSearch").focus();}
    });
  }
  if (["options","config"].includes(window.reviewOptions.open)) requestAnimationFrame(()=>{
    if (window.reviewOptions.open==="options") rail.querySelector('[data-provider="bcut"]').click();
    expand.click();
    $("recognitionCard").scrollIntoView({block:"start"});
  });
  const syncPreset=()=>{
    const name=currentAsrPreset.name || "选择预设";
    if(currentName.textContent!==name)currentName.textContent=name;
    dirty.hidden=!reviewPresetChanged();
    const label=dirty.hidden?name:name+"，已修改";
    choices.setAttribute("aria-label","识别预设，"+label);
    if(dirty.hidden){
      delete choices.dataset.title;
      currentName.dataset.title=name;
    }else{
      delete currentName.dataset.title;
      choices.dataset.title=name+" 已修改，点击更新或另存";
    }
    saveAs.textContent=currentAsrPreset.name?"另存为新预设…":"存为预设…";
    update.classList.toggle("hidden",dirty.hidden);
  };
  new MutationObserver(()=>{
    syncPreset();
    launcherWorkflow.refresh();
  }).observe($("currentAsrPresetName"),{childList:true});
  return ()=>{
    syncOutput();
    syncPreset();
    const required=!isLocalProvider() && provider().requiresApiKey!==false;
    const typed=keyInput.value.trim();
    asrKey.refresh();
    const invalid=required && typed && apiKeyFormatInvalid(typed);
    const missing=required && !typed && !provider().maskedApiKey && !provider().apiKey;
    const unsaved=required && typed && typed!==provider().apiKey;
    summary.dataset.keyState=!required?"none":missing||invalid?"missing":unsaved?"draft":"configured";
    const last=summary.lastElementChild;
    if (required && last) {
      const text=invalid?"密钥格式有误":missing?"未配置密钥":unsaved?"密钥未保存":"密钥已配置";
      if(last.textContent!==text)last.textContent=text;
    }
    const details=[];
    if($("testRun").checked)details.push("仅前 2 分钟");
    if(!$("generateKeyframes").disabled && $("generateKeyframes").checked)
      details.push($("generateThumbnails").checked?"高精度缩略图":"缩略图");
    if($("generateSpectral").checked)details.push("频谱");
    if(selectedModel().supportsSpeaker && $("speakerColors").checked)details.push("说话人配色");
    if($("debugRaw").checked)details.push("调试模式");
    const detail=details.join(" · ");
    overview.hidden=!detail;
    if(overview.getAttribute("aria-label")!==detail){
      overview.setAttribute("aria-label",detail);
      overview.replaceChildren(...details.map(text=>make("span",text)));
    }
    overview.classList.toggle("review-limited",$("testRun").checked);
  };
}
