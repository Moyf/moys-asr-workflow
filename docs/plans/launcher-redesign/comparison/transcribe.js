window.addEventListener("mawlauncherready", () => queueMicrotask(() => {
  const make = (tag, text) => Object.assign(document.createElement(tag), {textContent:text});
  const button = text => Object.assign(make("button",text),{type:"button",className:"inline-link"});
  const fields = $("singleMediaFields");
  const path = $("mediaPath").closest(".field");
  const icon = id => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    const use = document.createElementNS(svg.namespaceURI,"use");
    use.setAttribute("href","#"+id);
    svg.setAttribute("class","i");
    svg.setAttribute("aria-hidden","true");
    svg.append(use);
    return svg;
  };
  const thumb = make("div","");
  thumb.className = "review-thumb";
  thumb.append(icon("review-film"));
  $("selectedMediaSummary").querySelector("svg").replaceWith(thumb);
  const info = make("div","");
  info.className = "review-media-info";
  const edit = button("");
  edit.className = "review-media-name";
  edit.setAttribute("aria-controls","reviewMediaPath");
  edit.setAttribute("aria-labelledby","selectedMediaName");
  edit.setAttribute("aria-description","展开或收起媒体文件路径");
  const meta = make("div","");
  meta.className = "review-media-meta";
  // 离线样例只提供已知属性。视频音轨数来自与音轨下拉框相同的探测结果。
  const samples = new Map([
    [audioTrackPathKey(reviewMedia),["23:41","1920×1080","486 MB"]],
    [audioTrackPathKey("D:\\Demo\\clip.mp4"),["01:26","1280×720","32 MB"]],
    [audioTrackPathKey("D:\\Demo\\片尾.wav"),["00:30","48 kHz","5.5 MB","1 条音轨"]]
  ]);
  let lastMeta;
  function renderMediaMeta(media) {
    const key=audioTrackPathKey(media);
    const format=ext(media);
    const items=samples.get(key) || (MEDIA_EXTS.has(format)?[format.slice(1).toUpperCase()]:[]);
    const count=state.audioTrackCount;
    const values=VIDEO_EXTS.has(format) && state.audioTrackPath===key && Number.isInteger(count)
      ? [...items,count+" 条音轨"] : items;
    const text=values.join(" ");
    if(text===lastMeta)return;
    lastMeta=text;
    meta.replaceChildren(...values.map(value=>make("span",value)));
    meta.hidden=!values.length;
  }
  $("selectedMediaName").before(info);
  edit.append($("selectedMediaName"));
  info.append(edit,meta);
  path.id="reviewMediaPath";
  const showPath = visible => {
    path.hidden=!visible;
    edit.setAttribute("aria-expanded",String(visible));
  };
  showPath(false);
  edit.onclick=()=>{
    showPath(path.hidden);
    if (!path.hidden) $("mediaPath").focus();
  };
  $("mediaPath").addEventListener("keydown",event=>{
    if(event.key==="Escape"){showPath(false);edit.focus();}
  });
  const clear = $("clearMedia");
  clear.dataset.i18nTitle=clear.dataset.i18nAriaLabel=clear.dataset.i18n;
  delete clear.dataset.i18n;
  clear.title=clear.textContent;
  clear.setAttribute("aria-label",clear.textContent);
  clear.replaceChildren(icon("i-x"));
  const wrapControl = (control, action) => {
    const wrap = make("div","");
    wrap.className="review-media-control";
    control.before(wrap);
    wrap.append(control,action);
  };
  wrapControl($("audioTrack"),icon("review-chev"));
  const output=$("srtPath");
  const folder=button("");
  folder.title="编辑输出文件夹";
  folder.setAttribute("aria-label",folder.title);
  folder.append(icon("review-folder"));
  folder.onclick=()=>{
    output.focus();
    output.setSelectionRange(0,Math.max(0,output.value.lastIndexOf("\\"),output.value.lastIndexOf("/")));
  };
  wrapControl(output,folder);
  const syncRecognition = setupReviewRecognition({make,button,icon});
  const pipeline = make("div","");
  pipeline.className="review-pipeline";
  $("workflowReadiness").after(pipeline);
  const refresh = () => {
    const media = $("mediaPath").value.trim();
    renderMediaMeta(media);
    thumb.querySelector("use").setAttribute("href",VIDEO_EXTS.has(ext(media))?"#review-film":"#i-music");
    const selected = Boolean(media);
    fields.classList.toggle("review-selected",selected);
    if ($("mediaPathError").textContent.trim() || !$("mediaPathFlvHint").classList.contains("hidden")) showPath(true);
    else if (!selected && document.activeElement!==$("mediaPath")) showPath(false);
    $("mediaCard").classList.toggle("review-complete",selected);
    syncRecognition();
    for (const file of $("transcriptionResultFiles").children) {
      const name=file.getAttribute("aria-label")||"";
      file.dataset.role=/\.mosp$|\.json$/i.test(name)?"工程":/\.srt$/i.test(name)?"字幕":"产物";
    }
    const enabled = [...document.querySelectorAll("[data-auto-step-row]")].filter(row=>row.querySelector(".auto-step-switch").checked);
    pipeline.textContent = selected && !state.running && $("autoPostprocessEnabled").checked && enabled.length
      ? enabled.map(row=>row.querySelector("label").textContent.trim()).join(" → ") : "";
    pipeline.hidden=!pipeline.textContent || !$("transcriptionResult").classList.contains("hidden");
  };
  let frame=0;
  const schedule = () => { cancelAnimationFrame(frame); frame=requestAnimationFrame(refresh); };
  document.addEventListener("input",schedule);
  document.addEventListener("change",schedule);
  document.addEventListener("click",schedule);
  new MutationObserver(schedule).observe($("recognitionSummary"),{childList:true});
  refresh();
}));
