// Keep the original progress region attached to the bottom of the Launcher.
// Moving the controls preserves the running job, elapsed time and native handlers.
function setupReviewTaskPanel({make,button,icon}) {
  const page=$("pageTranscribe");
  const panel=$("taskProgress"),live=$("taskProgressLive"),result=$("transcriptionResult");
  const footer=$("start").closest("footer"),art=$("transcriptionArtwork");
  const log=$("toggleTaskLog"),stop=$("stop"),next=$("nextTranscription");
  const surface=make("div",""),controls=make("div","");
  surface.className="review-task-surface";
  controls.className="review-run-actions";
  const frames=make("span","");
  frames.id="reviewFramesStatus";
  frames.setAttribute("role","status");
  $("taskProgressElapsed").before(frames);
  function renderStages(rows,local,status) {
    if(frames.textContent!==status)frames.textContent=status;
    const short={prepare:"准备",server:local?"加载":"服务端",asr:"转写",align:"对齐",waveform:"波形",write:"写入",post:"后处理"};
    for(const row of rows){
      const full=make("span",row.textContent);
      const brief=make("span",short[row.dataset.step]||row.textContent);
      row.replaceChildren(full,brief);
    }
  }
  const expand=button("");
  expand.id="reviewExpandTask";
  expand.setAttribute("aria-controls","taskProgressSteps transcriptionResultFiles transcriptionResultChain");
  panel.append(surface);
  surface.append(art,live,result,controls,expand);
  $("reviewTranscription").prepend(icon("review-edit"));
  const home=new Map();
  for(const node of [panel,log,stop,next]){
    const anchor=document.createComment(node.id);
    node.before(anchor);
    home.set(node,anchor);
  }
  function place(node,target){
    const anchor=home.get(node);
    if(target){if(node.parentElement!==target)target.append(node)}
    else if(node.previousSibling!==anchor)anchor.after(node);
  }

  let compact=window.reviewOptions.compact;
  function arrange(){
    const visible=!panel.classList.contains("hidden") && reviewRoute()==="transcribe";
    const running=visible && !live.classList.contains("hidden");
    const done=visible && !result.classList.contains("hidden");
    panel.dataset.layout=compact?"compact":"bottom";
    // The batch page borrows this footer. Always give its controls back when leaving.
    const inlineProgress=running && compact;
    place(panel,inlineProgress?footer:null);
    place(log,running && !compact?controls:null);
    place(stop,running && !compact?controls:null);
    place(next,done?footer:null);
    if(next.parentElement===footer && next.nextElementSibling!==$("start"))$("start").before(next);
    footer.classList.toggle("review-task-merged",running && !compact);
    footer.classList.toggle("review-task-inline",inlineProgress);
    footer.classList.toggle("review-task-finished",done);
    expand.setAttribute("aria-expanded",String(!compact));
    expand.textContent=compact?"展开":"收起";
    expand.setAttribute("aria-label",expand.textContent+(running?"转写进度":"转写结果"));
    $("taskProgressTitle").textContent=document.body.classList.contains("review-post-running")?"自动后处理":"正在制作字幕";
  }
  expand.onclick=()=>{
    compact=!compact;
    arrange();
    expand.focus({preventScroll:true});
  };
  window.addEventListener("mawpagechange",arrange);
  $("closeTranscriptionResult").addEventListener("click",arrange);

  function formatResult(phase,data,artifacts,elapsed) {
    const total=data.reviewStepTotal??artifacts.length;
    const steps=total?"自动后处理 "+artifacts.length+"/"+total+" 完成":"";
    const title=$("transcriptionResultTitle").querySelector("span");
    if(phase==="done" && data.srtPath){
      title.textContent="字幕已生成";
      if(steps)title.append(make("span","，"),make("span",steps));
    }
    const seconds=data.reviewElapsedSeconds??Math.round(elapsed/1000);
    const duration=seconds>=60?Math.floor(seconds/60)+" 分 "+seconds%60+" 秒":seconds?seconds+" 秒":"不足 1 秒";
    const stats=Number.isInteger(data.segmentCount)?[data.segmentCount+" 条字幕"]:[];
    if(seconds || elapsed)stats.push("用时 "+duration);
    const meta=$("transcriptionResultMeta");
    meta.textContent=stats.join(" · ");
    const estimate=data.reviewAsrEstimate;
    if(estimate?.yuan>0 && Number.isFinite(estimate.yuan)){
      const amount=estimate.yuan.toFixed(estimate.yuan<0.01?4:2);
      const cost=make("span","预估转写费 "+amount+" 元");
      cost.className="review-asr-cost";
      cost.title="按 "+estimate.seconds+" 秒音频估算，仅含转写，不含 AI 后处理。实际费用以服务商账单为准。";
      if(stats.length)cost.prepend(make("span"," · "));
      meta.append(cost);
    }
    for(const file of $("transcriptionResultFiles").children){
      const name=file.getAttribute("aria-label");
      const label=/\.(mosp|json)$/i.test(name)?"最终工程":/\.srt$/i.test(name)?"最终字幕":"其他文件";
      file.prepend(icon("i-check"),make("small",label));
      file.setAttribute("aria-label",label+" "+name);
    }
    const chain=$("transcriptionResultChain"),view=chain.querySelector("button");
    if(view){
      view.textContent="查看";
      view.setAttribute("aria-label","查看中间结果");
      chain.prepend(make("span","原始转写"));
    }
    if(chain.childElementCount)chain.prepend(icon("review-folder"),make("small",view?"中间结果":"处理步骤"));
  }

  // Only mock actions in this page. No local file or server is opened by the review.
  const notice=make("div","");
  notice.id="reviewOutputNotice";
  notice.setAttribute("role","status");
  page.append(notice);
  let hide;
  function notify(text){
    clearTimeout(hide);
    notice.textContent="离线演示 · "+text;
    hide=setTimeout(()=>notice.textContent="",3200);
    return {ok:true};
  }
  const folder=api.open_containing_folder,intermediate=api.open_postprocess_folder;
  api.open_containing_folder=async request=>reviewRoute()==="transcribe"?
    notify("所在文件夹 "+request.path.slice(0,Math.max(request.path.lastIndexOf("\\"),request.path.lastIndexOf("/")))):folder(request);
  api.open_postprocess_folder=async request=>reviewRoute()==="transcribe"?
    notify("中间结果 "+request.directory):intermediate(request);

  return {renderStages,update(phase,data,artifacts,elapsed){
    panel.dataset.status=phase;
    if(phase==="failed" && art.parentElement===surface)$("mediaCard").querySelector(".media-card-header").after(art);
    else if(phase!=="failed" && art.parentElement!==surface)surface.prepend(art);
    if(data)formatResult(phase,data,artifacts,elapsed);
    arrange();
  }};
}
