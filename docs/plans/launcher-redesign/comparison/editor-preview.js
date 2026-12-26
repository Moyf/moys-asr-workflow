// The offline handoff simulates an Editor window. No project content or native path is read.
function setupReviewEditor({make,button,icon}) {
  const options=window.reviewOptions;
  const history=$("recordRecentProjects"),section=$("recentProjectsSettings");
  const preference=make("input","");
  preference.type="checkbox";
  preference.id="reviewReopenLast";
  preference.setAttribute("aria-describedby","reviewReopenHint");
  const label=make("label","");
  label.className="check-field settings-toggle";
  preference.className="auto-head-switch";
  const copy=make("span","");
  copy.className="settings-toggle-copy";
  const hint=make("span","");
  hint.id="reviewReopenHint";
  hint.className="hint";
  reviewLabel(section.querySelector(".hint"),"只在本机保存工程路径和时间，最多保留 30 条。");
  copy.append(make("span","打开编辑器时恢复上次编辑的工程"),hint);
  label.append(copy,preference);
  $("clearRecentProjects").before(label);
  let resume=options.reopenLast!==false;
  function syncPreference(){
    preference.disabled=!history.checked || history.disabled;
    preference.checked=history.checked && resume;
    hint.textContent=!history.checked?"先开启「记录最近工程」即可使用。":
      resume?"没有指定工程时生效。上次的工程不可用时，打开空白编辑器。":"没有指定工程时，直接打开空白编辑器。";
  }
  preference.onchange=()=>{
    resume=preference.checked;
    parent.postMessage({reviewReopenLast:resume},"*");
    syncPreference();
  };
  syncPreference();

  // A newly generated project also appears in Recents. Only a successful editor
  // handoff or an in-editor open can change the separately tracked last project.
  const lastKey="maw.review.lastEdited";
  const update=api.update_recent_projects;
  api.update_recent_projects=async request=>{
    const result=await update(request);
    if(result.ok){
      const last=localStorage.getItem(lastKey);
      if(request.action==="clear" || request.action==="remove" && request.path===last)localStorage.removeItem(lastKey);
      if(request.action==="relocate" && last && request.previousPath===last)localStorage.setItem(lastKey,request.path);
    }
    return result;
  };

  const dialog=make("dialog","");
  dialog.id="reviewEditor";
  dialog.setAttribute("aria-labelledby","reviewEditorTitle");
  const head=make("header","");
  const title=make("h2","MAWE 字幕编辑器");
  title.id="reviewEditorTitle";
  const close=button("");
  reviewIconButton(close,icon,"i-x","关闭编辑器预览");
  close.id="reviewCloseEditor";
  close.onclick=()=>dialog.close();
  head.append(icon("review-edit"),title,make("small","离线预览"),close);
  const content=make("div","");
  content.className="review-editor-content";
  const current=make("div","");
  current.className="review-editor-file";
  current.setAttribute("role","status");
  const drop=button("");
  drop.id="reviewEditorDrop";
  drop.className="";
  const choose=make("span","选择文件");
  drop.append(icon("i-upload"),make("span","拖入工程或字幕，或"),choose);
  const picker=make("input","");
  picker.type="file";
  picker.accept=".mosp,.json,.srt,.lrc";
  picker.hidden=true;
  picker.id="reviewEditorPicker";
  drop.onclick=()=>picker.click();
  const error=make("p","");
  error.setAttribute("role","alert");
  const recent=make("section","");
  recent.className="review-editor-recent";
  const foot=make("footer","");
  const settings=button("启动设置");
  settings.id="reviewEditorSettings";
  function openPreference(){
    openSettings(section.id,history.checked?preference.id:history.id);
  }
  settings.onclick=()=>{dialog.close();openPreference()};
  foot.append(make("span","预览仅显示文件信息，不读取文件内容。"),settings);
  content.append(current,drop,picker,error,recent);
  dialog.append(head,content,foot);
  document.body.append(dialog);

  let entries=[],record=false,standalone=false,launchDefault=false;
  function display(path,reason){
    const entry=entries.find(item=>item.path===path);
    const info=make("div","");
    info.append(make("strong",path?baseName(path):"空白编辑器"),
      make("p",[reason,entry?.segments?entry.segments+" 条字幕":""].filter(Boolean).join(" · ")));
    current.replaceChildren(reviewLibraryIcon(icon,"i-doc"),info);
    error.textContent="";
    const projects=entries.filter(item=>item.exists!==false && item.path!==path).slice(0,3);
    recent.hidden=!record || !projects.length;
    recent.replaceChildren(make("h3","最近工程"));
    for(const item of projects){
      const row=button("");
      row.className="review-editor-recent-row";
      row.append(icon("review-folder"),make("span",baseName(item.path)),make("small","打开"));
      row.title=item.path;
      row.onclick=()=>selectProject(item.path);
      recent.append(row);
    }
  }
  function selectProject(path){
    const project=PROJECT_EXTS.has(ext(path));
    if(project && record){
      localStorage.setItem(lastKey,path);
      entries=[entries.find(item=>item.path===path)||{path,exists:true},...entries.filter(item=>item.path!==path)];
      launcherProjects.remember(path);
    }
    state.serverProjectPath=project?path:"";
    launcherProjects.renderServer();
    display(path,project?"已打开工程":"已导入字幕");
  }
  function readSelection(files){
    if(files.length!==1 || !/\.(mosp|json|srt|lrc)$/i.test(files[0].name)){
      error.textContent="请一次选择一个 .mosp、.json、.srt 或 .lrc 文件。";
      return;
    }
    // Browser File objects reveal a name, not a verified desktop path.
    selectProject("演示文件\\"+files[0].name);
  }
  picker.onchange=()=>{readSelection(picker.files);picker.value=""};
  for(const type of ["dragover","drop","dragleave"])dialog.addEventListener(type,event=>{
    event.preventDefault();
    event.stopPropagation();
    drop.classList.toggle("drag-over",type==="dragover");
    if(type==="drop")readSelection(event.dataTransfer.files);
  },true);

  // Preserve the existing project-specific and active-server flows. Blank
  // launches from the Projects page or the import command always bypass resume.
  const visit=api.open_url;
  api.open_url=async request=>{
    if(!request.editor)return visit(request);
    const result=await bridge("get_recent_projects");
    record=result.ok && result.enabled!==false;
    entries=record?result.entries:[];
    const last=localStorage.getItem(lastKey);
    const explicit=state.serverProjectPath;
    const restore=launchDefault && !explicit && resume && record && entries.some(item=>item.path===last && item.exists!==false);
    standalone=!explicit && !state.detectedServerUrl;
    const path=explicit || (restore?last:"");
    if(restore){state.serverProjectPath=last;launcherProjects.renderServer()}
    if(record && explicit && entries.some(item=>item.path===explicit))localStorage.setItem(lastKey,explicit);
    const reason=restore?"已恢复上次编辑的工程":path?"已打开工程":
      launchDefault && resume && record && last?"上次的工程不可用，请重新选择。":"可以直接打开工程或导入字幕。";
    display(path,reason);
    if(!dialog.open)dialog.showModal();
    drop.focus({preventScroll:true});
    return {ok:true};
  };
  dialog.addEventListener("close",()=>{
    if(standalone && state.serverRunning)void stopEditorServer();
    standalone=false;
    drop.classList.remove("drag-over");
  });
  async function open(){
    if(state.serverStarting || state.serverStopping)return;
    if($("jsonPath").value.trim())return openServerEditor();
    if(state.serverRunning || state.detectedServerUrl){
      return openEditorInBrowser(state.detectedServerUrl || "http://127.0.0.1:"+currentServerPort()+"/");
    }
    launchDefault=true;
    try{await openServerEditor({allowBlank:true})}
    finally{launchDefault=false}
  }
  requestAnimationFrame(()=>{
    if(options.open==="editor-settings")openPreference();
    if(options.open==="editor")void open();
    if(options.open==="blank")$("projectOpenBlank").click();
  });
  return {open,syncPreference};
}
