// Keep the original progress region attached to the bottom of the Launcher.
// Moving the controls preserves the running job, elapsed time and native handlers.
function setupTranscriptionPanel({make,button,icon}) {
  const panel=$("taskProgress"),live=$("taskProgressLive"),result=$("transcriptionResult");
  const footer=$("start").closest("footer"),art=$("transcriptionArtwork");
  const log=$("toggleTaskLog"),stop=$("stop"),next=$("nextTranscription");
  const review=$("reviewReturn");
  const surface=make("div",""),controls=make("div","");
  surface.className="asr-task-surface";
  controls.className="asr-run-actions";
  const frames=make("span","");
  frames.id="asrFramesStatus";
  frames.setAttribute("role","status");
  $("taskProgressElapsed").before(frames);
  function renderStages(rows,local,status) {
    if(frames.textContent!==status)frames.textContent=status;

    for(const row of rows){
      const full=make("span",row.textContent);
      const brief=make("span",t("asr_short_" + (row.dataset.step === "server" && local ? "local" : row.dataset.step)));
      row.replaceChildren(full,brief);
    }
  }
  const expand=button("");
  expand.id="asrExpandTask";
  expand.setAttribute("aria-controls","taskProgressSteps transcriptionResultFiles transcriptionResultChain");
  panel.append(surface);
  surface.append(art,live,result,controls,expand);
  $("reviewTranscription").prepend(icon("i-edit"));
  const home=new Map();
  for(const node of [panel,log,stop,next,review]){
    const anchor=document.createComment(node.id);
    node.before(anchor);
    home.set(node,anchor);
  }
  function place(node,target){
    const anchor=home.get(node);
    if(target){if(node.parentElement!==target)target.append(node)}
    else if(node.previousSibling!==anchor)anchor.after(node);
  }

  let compact=false;
  function arrange(){
    const visible=!panel.classList.contains("hidden") && launcherRuntime.getActivePage()==="transcribe";
    const running=visible && !live.classList.contains("hidden");
    const done=visible && !result.classList.contains("hidden");
    panel.dataset.layout=compact?"compact":"bottom";
    // The batch page borrows this footer. Always give its controls back when leaving.
    const inlineProgress=running && compact;
    // Keep the return action clear of Stop even when the panel is collapsed.
    if (running) {
      if (review.parentElement !== $("pageTranscribe")) home.get(panel).before(review);
    } else place(review, null);
    place(panel,inlineProgress?footer:null);
    place(log,running && !compact?controls:null);
    place(stop,running && !compact?controls:null);
    place(next,done?footer:null);
    if(next.parentElement===footer && next.nextElementSibling!==$("start"))$("start").before(next);
    footer.classList.toggle("asr-task-merged",running && !compact);
    footer.classList.toggle("asr-task-inline",inlineProgress);
    footer.classList.toggle("asr-task-finished",done);
    expand.setAttribute("aria-expanded",String(!compact));
    expand.textContent=t(compact ? "asr_expand" : "asr_collapse");
    expand.setAttribute("aria-label",expand.textContent+" · "+t(running ? "asr_progress" : "asr_results"));
    $("taskProgressTitle").textContent=t(document.body.classList.contains("asr-post-running") ? "auto_postprocess_title" : "asr_running");
  }
  expand.onclick=()=>{
    compact=!compact;
    arrange();
    expand.focus({preventScroll:true});
  };
  window.addEventListener("mawpagechange",arrange);
  $("closeTranscriptionResult").addEventListener("click",arrange);

  return {renderStages,update(phase){
    panel.dataset.status=phase;
    if(phase==="failed" && art.parentElement===surface)$("mediaCard").querySelector(".media-card-header").after(art);
    else if(phase!=="failed" && art.parentElement!==surface)surface.prepend(art);
    arrange();
  }};
}
