// Compiled alongside the real Launcher. Only the sandboxed review frames load this file.
const reviewMedia = "D:\\Videos\\访谈\\访谈-第三期-完整版.mp4";
// Use identical sample media and presets in the design and the current Launcher.
const reviewQueueMedia = new Map([
  ["D:\\Videos\\访谈\\访谈-第一期.mp4",1421],["D:\\Videos\\访谈\\访谈-第二期.mp4",1502],
  ["E:\\Podcast\\播客-番外.m4a",1405],[reviewMedia,1421],["D:\\Demo\\clip.mp4",86]
]);
function reviewPresetSamples(base,binding) {
  return [
    {name:"口播默认",description:"自动识别语言，使用默认断句设置。",options:base},
    {name:"术语访谈",description:"为技术访谈加入 3 个常用热词。",binding,
      options:{...base,qwenAudioHotwordsMode:"text",qwenAudioHotwords:"Obsidian\nGodot\nMAW"}},
    {name:"两分钟试转",description:"只转写开头两分钟，检查识别效果。",options:{...base,testRun:true}}
  ];
}
const reviewDemoKey = "sk-" + "x".repeat(28) + "demo";
// Each scene gets a fresh sandbox. Only the selected startup page survives in the review window.
window.addEventListener("mawlauncherready", () => {
  state.config.startupPage = window.reviewOptions.startupPage;
  const save = api.save_prefs;
  api.save_prefs = async payload => {
    const result = await save(payload);
    if (result?.ok && payload.startupPage) parent.postMessage({reviewStartupPage:payload.startupPage},"*");
    return result;
  };
}, {once:true});
window.addEventListener("mawlauncherready", () => queueMicrotask(async () => {
  const { scene, theme } = window.reviewOptions;
  // P2 uses the working tree's progress renderer. Only P1 has the synthetic
  // step timeline, estimate helpers and batch preview installed.
  const version = window.p2Preview ? "current" : window.reviewOptions.version;
  const postDemo=scene==="postprocess" && version==="integrated";
  const doneDemo=scene==="done" && version==="integrated";
  const reviewResult=(srtPath,stepTotal,keep,request)=>({
    srtPath,jsonPath:srtPath.replace(/\.srt$/i,".mosp"),segmentCount:412,
    ...(version==="integrated" && {reviewStepTotal:stepTotal,reviewAsrEstimate:reviewAsrEstimate(request,reviewDashScopeRate)}),
    ...(version==="integrated" && keep && stepTotal>0 && {
      postprocessRunDirectory:srtPath.replace(/\.srt$/i,"_中间结果"),
      completionManifestPath:srtPath.replace(/\.srt$/i,"_中间结果\\manifest.json")
    })
  });
  let skipToPost=postDemo;
  const media = version==="integrated" && scene!=="queue" ? reviewMedia : "D:\\Demo\\访谈-第三期.mp4";
  if (version==="integrated") {
    const tracks = api.get_audio_tracks, output = api.default_output;
    const isInterview = path => audioTrackPathKey(path)===audioTrackPathKey(reviewMedia);
    api.get_audio_tracks = async request => !isInterview(request.mediaPath) ? tracks(request) : {
      ok:true, tracks:["中文","英文"].map((language,i)=>({
        audioIndex:i, streamIndex:i+1, default:i===0, channels:2, sampleRate:48000,
        reviewLabel:"#"+(i+1)+" "+language+" · AAC 48 kHz 立体声"
      }))
    };
    api.default_output = async request => {
      const result = await output(request);
      if (isInterview(request.mediaPath)) result.path=result.path.replace("\\_maw\\","\\");
      if (doneDemo && isInterview(request.mediaPath)) result.path=result.path.replace(/-完整版(?=\.)/,"");
      return result;
    };
  }
  const emit = event => launcherRuntime.onBackendEvent(event);
  // Both Launcher frames use the same paced mock and the real progress renderer.
  let timer;
  const cancel = api.cancel_transcription;
  api.cancel_transcription = payload => {
    clearTimeout(timer);
    return cancel(payload);
  };
  api.start_transcription = async payload => {
    clearTimeout(timer);
    const {providerId, modelId, alignmentModel, autoPostprocess, srtPath} = payload;
    const local = providerId === "local";
    const align = !alignmentModel ? "" : modelId.includes("moss") ? "after_write" : "before_cache";
    const steps = autoPostprocess?.enabled ? autoPostprocess.steps.filter(step => step.enabled) : [];
    const runId = String(performance.now());
    const timeline = [];
    const stage = (stage, seconds = 3) => timeline.push([seconds, {type:"transcription_stage", runId, stage}]);
    const frames = status => timeline.push([0, {type:"transcription_frames", runId, status}]);
    timeline.push([3, {type:"transcription_stage", runId, stage:"prepare", local, align,
      frames:payload.generateKeyframes, exact:payload.generateThumbnails, postprocess:steps.length > 0}]);
    if (local) stage("server");
    else { stage("upload"); stage("queued"); }
    stage("asr", 7);
    stage("parse");
    if (align === "before_cache") stage("align");
    frames("queued");
    stage("waveform");
    frames("running");
    stage("write");
    if (align === "after_write") stage("align");
    frames("done");
    if(version==="integrated"){
      if(skipToPost)for(const entry of timeline)entry[0]=0;
      launcherRuntime.reviewStepProgress.prepare(steps,runId,timeline,skipToPost);
      skipToPost=false;
    } else for (const {id} of steps) {
      timeline.push([3, {type:"postprocess_pipeline", stage:"step_start", step:id}]);
      timeline.push([0, {type:"postprocess_pipeline", stage:"step_done", step:id}]);
    }
    timeline.push([0, {type:"done", result:reviewResult(srtPath,steps.length,autoPostprocess?.retainIntermediate,payload)}]);
    function advance() {
      while (timeline.length) {
        const [seconds, event] = timeline.shift();
        emit(event);
        if (seconds) { timer = setTimeout(advance, seconds * 1000); return; }
      }
    }
    advance();
    return {ok:true};
  };
  setTheme(theme);
  if (version==="current" && ["projects","workbench"].includes(scene)) setupReviewProjectBackend();
  const reviewBatch = ["batch","queue"].includes(scene);
  if (["ready", "nokey", "running", "done", "sheet"].includes(scene) || reviewBatch || postDemo) {
    setMedia(media);
    if (scene !== "nokey") $("apiKey").value = version==="integrated" || reviewBatch ? reviewDemoKey : "sk-" + "x".repeat(32);
    launcherWorkflow.refresh();
  }
  if (reviewBatch && version==="current") {
    for (const sample of reviewPresetSamples(collectAsrPreset(),currentModelBinding())) {
      await api.recognition_presets({action:"create",...sample});
    }
  }
  const reviewSheet=scene==="sheet" && version==="integrated";
  if (scene === "sheet" && !reviewSheet) {
    $("autoPostprocessEnabled").click();
    $("configureAutoReplace").click();
  } else if (scene === "done" && !doneDemo) {
    setRunning(true, media);
    emit({type:"done", result:{
      jsonPath:media.replace(/\.mp4$/,".mosp"), srtPath:media.replace(/\.mp4$/,".srt"), segmentCount:412
    }});
  } else if (scene === "onboarding") {
    $("helpOnboarding").click();
  } else if (scene === "startup") {
    navigateTo(state.config.startupPage);
  } else if (["settings", "runtime", "llm"].includes(scene)) {
    $("settingsButton").click();
    if (scene !== "settings") $(scene==="runtime"?"settingsRuntimeTab":"settingsLlmTab").click();
    if (version==="current" && window.reviewOptions.open==="editor-settings")
      requestAnimationFrame(()=>openSettings("recentProjectsSettings","reopenLastProject"));
  } else if (Object.hasOwn(routes,scene)) {
    $("navToolbox").click();
    $(routes[scene]).click();
    if(scene==="match"){
      $("matchOptions").open=true;
      requestAnimationFrame(()=>$("matchOptions").scrollIntoView({block:"nearest"}));
    }
  } else if (["projects","workbench","batch"].includes(scene)) navigateTo(scene);
  if (scene==="ready" || scene==="running" || reviewSheet || reviewBatch || postDemo || doneDemo) {
    $("postprocessReplacements").value="m o s e => MOSE";
    $("postprocessReplacements").dispatchEvent(new Event("input",{bubbles:true}));
    if (!$("autoPostprocessEnabled").checked) $("autoPostprocessEnabled").click();
    const configured=postDemo || doneDemo?["Replace","Proofread","Resegment"]:["Replace"];
    if(postDemo)configured.push("Translate");
    for(const id of configured) {
      const step=$("autoStep"+id);
      if(step.checked)continue;
      step.checked=true;
      step.dispatchEvent(new Event("change",{bubbles:true}));
    }
    if (reviewSheet) $("configureAutoReplace").click();
    if (doneDemo) {
      const srt=media.replace(/-完整版\.mp4$/,".srt");
      setRunning(true,media);
      for(const id of configured)emit({type:"postprocess_pipeline",stage:"step_done",step:id.toLowerCase()});
      emit({type:"done",result:{...reviewResult(srt,configured.length,true,formPayload()),reviewElapsedSeconds:98}});
    }
    if (scene==="running" || postDemo) requestAnimationFrame(()=>$("start").click());
  }
  if (reviewBatch && version==="current") {
    const paths=[...reviewQueueMedia.keys()].slice(0,3);
    provider().apiKey=$("apiKey").value;
    provider().maskedApiKey="••••demo";
    const probe=api.get_audio_tracks;
    api.get_audio_tracks=async request=>{
      const result=await probe(request);
      const seconds=reviewQueueMedia.get(request.mediaPath);
      if(seconds)result.metadata.durationSeconds=seconds;
      return result;
    };
    launcherRuntime.addBatchPaths(paths);
    if (scene==="queue") {
      emit({type:"batch_started",total:paths.length});
      emit({type:"batch_item",index:0,status:"done",srtPath:paths[0].replace(/\.mp4$/,".srt")});
      emit({type:"batch_item",index:1,status:"running"});
      emit({type:"batch_item_stage",index:1,stage:"prepare",postprocess:true});
      emit({type:"batch_item_stage",index:1,stage:"asr"});
    }
  }
  parent.postMessage({reviewReady:true},"*");
  function reportScene() {
    let next=reviewRoute();
    if(next==="transcribe"){
      if($("postprocessSheet").classList.contains("open")) next="sheet";
      else if(state.running) next=postDemo?"postprocess":"running";
      else if(!$("transcriptionResult").classList.contains("hidden")) next="done";
      else if(!$("mediaPath").value) next="empty";
      else if(version==="integrated" && provider().requiresApiKey===false) next="ready";
      else next=$("start").disabled && !$("apiKey").value && !isLocalProvider()?"nokey":"ready";
    } else if(next==="settings") {
      next=document.querySelector(".settings-tab.active")?.dataset.settingsTab;
      if(!["llm","runtime"].includes(next))next="settings";
    } else if(next==="batch" && document.querySelector(".batch-row.running")) next="queue";
    parent.postMessage({observedScene:next},"*");
  }
  document.addEventListener("click",()=>requestAnimationFrame(reportScene));
  document.addEventListener("keydown",event=>{
    if(event.target.closest?.("#toolboxToolNav"))requestAnimationFrame(reportScene);
  });
  window.addEventListener("mawpagechange",()=>requestAnimationFrame(reportScene));
  const observer = new MutationObserver(reportScene);
  for (const id of ["taskProgressLive","transcriptionResult"]) {
    observer.observe($(id),{attributes:true,attributeFilter:["class"]});
  }
  // Esc 关闭抽屉不触发 click，场景选择器也要跟着回到转写页。
  if(version==="integrated")observer.observe($("postprocessSheet"),{attributes:true,attributeFilter:["class"]});
}));
window.addEventListener("message",event=>{
  if(event.source!==parent)return;
  if(["dark","light"].includes(event.data?.theme))setTheme(event.data.theme);
  // A parked frame keeps its own form draft, but startup preferences belong to the review window.
  const page=event.data?.startupPage;
  if(state.config && ["workbench","transcribe"].includes(page) && page!==state.config.startupPage){
    state.config.startupPage=page;
    renderStartupPageSetting(page);
  }
});

function setupReviewProjectBackend() {
  // Keep editor and folder handoffs inside this isolated preview.
  const strip=document.querySelector(".project-server-strip");
  const card=$("serverCard"), media=$("serverMediaField");
  const notice=document.createElement("p");
  notice.className="hint review-project-notice";
  if(window.reviewOptions.version==="current"){
    const visit=api.open_url;
    api.open_url=async request=>request.editor?
      notify("离线演示 · "+(state.serverProjectPath?baseName(state.serverProjectPath):"空白编辑器")):visit(request);
  }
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
      if(baseName(request.jsonPath)===baseName(subtitles))return {ok:true,canEditWithoutMedia:true,hasMedia:false,mediaExists:false};
      if(baseName(request.jsonPath)===baseName(missing))return {ok:true,canEditWithoutMedia:true,hasMedia:true,mediaExists:false};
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
  const launch=api.start_server;
  api.start_server=async request=>{
    const {port,jsonPath,mediaPath,rememberMedia}=request;
    if(window.reviewOptions.version==="current")await launch(request);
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
