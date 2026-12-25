// Reuse the Launcher history, project picker and media checks inside the prototype's three sections.
function setupReviewProjects({make,button,icon}) {
  const page=$("pageProjects"), header=page.querySelector(".project-toolbar");
  const strip=page.querySelector(".project-server-strip"), recent=page.querySelector(".recent-projects-card");
  const list=$("recentProjectList"), search=$("recentProjectSearch"), server=$("projectServerState");
  const card=$("serverCard"), field=$("jsonPath").closest(".field"), media=$("serverMediaField");
  const searchBox=make("label","");
  searchBox.className="review-search";
  search.before(searchBox);
  searchBox.append(icon("review-search"),search);
  const subtitle=make("p","继续编辑已有工程，或打开空白编辑器后再导入工程或字幕。");
  subtitle.className="page-sub";
  header.append(subtitle);
  recent.before(strip);
  reviewLabel($("projectStopServer"),"停止");
  reviewLabel($("projectOpenEditor"),"在浏览器打开").prepend(icon("review-ext"));
  $("serviceSettings").hidden=true;
  const note=page.querySelector(".recent-projects-note");
  const local=reviewLabel(note.querySelector(".hint"),"记录仅保留在本机，可在");
  local.append(reviewLabel($("manageHistory"),"设置 → 通用"),document.createTextNode("管理。"));
  const more=button("");
  more.id="reviewShowProjects";
  more.setAttribute("aria-controls","recentProjectList");
  note.append(more);
  let expanded=false;
  function limit() {
    const rows=[...list.children];
    const all=expanded || Boolean(search.value.trim());
    rows.forEach((row,i)=>row.hidden=!all && i>=4);
    more.hidden=rows.length<=4 || Boolean(search.value.trim());
    more.setAttribute("aria-expanded",String(all));
    more.textContent=expanded?"收起":"显示更多（"+rows.length+"）";
  }
  more.onclick=()=>{
    expanded=!expanded;
    limit();
    if(!expanded)recent.scrollIntoView({block:"nearest"});
  };
  function decorate(row,entry,update) {
    const actions=row.querySelector(".recent-project-actions"), detail=row.querySelector(".hint");
    const name=row.querySelector("strong");
    row.dataset.path=entry.path;
    const symbol={music:"i-music",film:"review-film"}[entry.kind]||"i-doc";
    row.firstElementChild.replaceWith(reviewLibraryIcon(icon,symbol));
    const time=row.querySelector(".project-time");
    const then=new Date(entry.openedAt), yesterday=new Date();
    yesterday.setDate(yesterday.getDate()-1);
    const clock=then.toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"});
    const date=then.toDateString()===new Date().toDateString()?"今天 "+clock:
      then.toDateString()===yesterday.toDateString()?"昨天 "+clock:
      then.toLocaleDateString("zh-CN",{month:"long",day:"numeric"});
    detail.textContent=[entry.exists?detail.textContent:"文件已移动或删除",Number.isNaN(then.getTime())?"":date,
      entry.segments?entry.segments+" 条字幕":""].filter(Boolean).join(" · ");
    time.remove();
    name.querySelector(".recent-project-active")?.remove();
    const quick=button("");
    if(entry.exists) {
      reviewIconButton(quick,icon,"review-folder","打开所在文件夹");
      quick.onclick=()=>bridge("open_containing_folder",{path:entry.path});
      actions.prepend(quick);
    } else {
      reviewIconButton(quick,icon,"i-x","从最近工程移除");
      quick.onclick=()=>update({action:"remove",path:entry.path});
      actions.insertBefore(quick,actions.lastChild);
    }
  }
  recent.after(card);
  reviewLabel($("serverTitle"),"打开其他工程");
  card.querySelector(".project-close").hidden=true;
  const manual=reviewLabel($("projectChoose"),"输入路径");
  manual.className="inline-link";
  $("serverTitle").after(manual);
  $("jsonPath").removeAttribute("autofocus");
  const drop=button("");
  drop.className="";drop.id="reviewProjectDrop";
  drop.append(icon("i-upload"),make("span","拖入 .mosp / .json 工程，或 "),make("span","选择文件"));
  drop.onclick=()=>$("pickJson").click();
  field.before(drop);
  bindDropField(drop.id,"json","jsonPath");
  drop.addEventListener("drop",event=>{
    const files=event.dataTransfer.files;
    if(!files.length)return;
    event.preventDefault();
    event.stopPropagation();
    expand();
    handleRoutedDrop(files[0].name,files.length,"projectDropZone");
  });
  const open=$("projectOpenSelected");
  const bottom=open.parentElement;
  $("projectDropZone").append(open);
  reviewLabel(open,"打开");
  const port=$("port").closest(".field");
  port.classList.add("review-port");
  bottom.append($("projectOpenBlank"),$("openSampleProject"),$("projectOpenPortable"),port);
  reviewLabel($("refreshServerStatus"),"刷新状态");
  $("projectOpenBlank").prepend(icon("i-doc"));
  $("serverMediaPath").placeholder="选择音频或视频用于预览";
  $("serverMediaHint").classList.remove("warn");
  $("serverMediaPath").setAttribute("aria-describedby","serverMediaHint serverMediaPathError");
  $("serverMediaPath").addEventListener("input",()=>{
    if(!$("serverMediaPath").value.trim())$("serverRememberMedia").checked=false;
  });
  function expand(){
    field.hidden=false;
    drop.hidden=true;
    manual.hidden=true;
    card.scrollIntoView({block:"nearest"});
  }
  field.hidden=true;
  function sync(running) {
    const active=state.serverProjectPath;
    strip.classList.toggle("review-online",running);
    if(!state.serverStarting) {
      server.replaceChildren(make("strong",running?"编辑器服务运行中":"编辑器服务未启动"));
      if(running)server.append(document.createTextNode(" · 127.0.0.1:"+currentServerPort()+(active?" · 当前："+baseName(active):"")));
    }
    $("projectOpenEditor").classList.toggle("hidden",!running);
    for(const row of list.children) {
      const current=running && row.dataset.path===active;
      const badge=row.querySelector(".recent-project-active");
      if(current && !badge) {
        const tag=make("span","正在编辑");
        tag.className="recent-project-active";
        row.querySelector("strong").append(tag);
      } else if(!current)badge?.remove();
      const action=row.querySelector(".recent-project-actions .ghost:not(.project-more),.recent-project-actions .primary");
      if(action) {
        action.classList.toggle("primary",current);
        action.classList.toggle("ghost",!current);
      }
    }
    limit();
    const chosen=Boolean($("jsonPath").value.trim());
    if(chosen && field.hidden)expand();
    // A new project must be chosen before attaching a replacement media file.
    media.classList.toggle("review-media-idle",!chosen);
    $("serverMediaPath").disabled=$("pickServerMedia").disabled=!chosen;
    media.title=chosen?"":"请先选择工程文件";
  }
  launcherRuntime.reviewProjects={decorate,sync,expand};

  // Keep editor and folder handoffs inside this isolated preview.
  const notice=make("p","");
  notice.className="hint review-project-notice";
  notice.setAttribute("role","status");
  strip.after(notice);
  let hide;
  function notify(text){
    clearTimeout(hide);
    notice.textContent=text;
    hide=setTimeout(()=>notice.textContent="",3500);
    return {ok:true};
  }
  const choose=api.choose_file, check=api.check_server_media;
  const subtitles="D:\\字幕\\纯字幕示例.mosp";
  const missing="D:\\Videos\\课程\\课程-第 5 讲.mosp";
  api.choose_file=async request=>request.kind==="json"?
    {ok:true,path:request.previousPath?missing:subtitles}:choose(request);
  const linked=new Set();
  api.check_server_media=async request=>{
    if(!PROJECT_EXTS.has(ext(request.jsonPath)))return {ok:false,field:"jsonPath",code:"server_project_unreadable"};
    if(!linked.has(request.jsonPath)) {
      if(baseName(request.jsonPath)===baseName(subtitles))return {ok:true,hasMedia:false,mediaExists:false};
      if(baseName(request.jsonPath)===baseName(missing))return {ok:true,hasMedia:true,mediaExists:false};
    }
    return check(request);
  };
  const folder=api.open_containing_folder;
  api.open_containing_folder=async request=>reviewRoute()==="projects"?
    notify("离线演示 · 所在文件夹 "+request.path.slice(0,Math.max(request.path.lastIndexOf("\\"),request.path.lastIndexOf("/")))):folder(request);
  const onlyCaptions=window.reviewOptions.open==="subtitles";
  let servicePort=window.reviewOptions.scene==="projects" && !onlyCaptions && window.reviewOptions.open!=="blank"?currentServerPort():"";
  if(servicePort){
    // Ignore the outstanding startup check from before the review's mock was installed.
    serverStatusRequest+=1;
    state.serverRunning=true;
    state.serverProjectPath="D:\\Videos\\访谈\\访谈-第三期.mosp";
    state.detectedServerUrl="";
  }
  api.get_server_status=async ({port})=>({ok:true,running:Boolean(servicePort) && String(port)===servicePort,url:"http://127.0.0.1:"+port+"/"});
  api.start_server=async ({port,jsonPath,mediaPath,rememberMedia})=>{
    if(jsonPath && mediaPath && rememberMedia) {
      linked.add(jsonPath);
      media.classList.add("hidden");
    }
    servicePort=String(port);
    return {ok:true,url:"http://127.0.0.1:"+port+"/"};
  };
  api.start_sample_project=async request=>({...await api.start_server(request),projectPath:"D:\\Demo\\示例工程.mosp"});
  api.start_workbench_blank=async request=>servicePort?{ok:false,code:"sample_project_editor_active"}:api.start_server(request);
  api.stop_server=async ()=>{servicePort="";return {ok:true};};
  launcherProjects.renderServer();
  void launcherProjects.load();
  if(onlyCaptions)requestAnimationFrame(()=>{
    setJsonPath(subtitles);
    requestAnimationFrame(()=>card.scrollIntoView({block:"nearest"}));
  });
}
