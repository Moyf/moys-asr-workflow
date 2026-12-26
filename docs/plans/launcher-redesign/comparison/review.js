const pages=REVIEW_PAGES;
const $=id=>document.getElementById(id);
const scenes=[
  ["empty","未选择文件"],["ready","已选择文件"],["nokey","缺少密钥"],["sheet","配置处理步骤"],
  ["running","转写中"],["postprocess","后处理中"],["done","已完成"],["batch","批量队列"],["queue","批量处理中"],
  ["match","文稿修正"],["ai5","AI 校对"],["ocr","OCR 去重"],["burn","烧录字幕"],["settings","通用设置"],
  ["runtime","运行环境"],["llm","AI 模型设置"],["projects","工程"],["workbench","工作台"],["onboarding","新手引导"]
];
const batches=[
 ["P0","评审工具","四版切换、场景直达、明暗主题和窗口宽度。","本地工具"],
 ["P1","转写","评审媒体摘要、预设、步骤顺序、底栏及状态切换。","设计待确认"],
 ["P2","工具箱与 AI 处理","沿用已有交互样稿，评审共享输入、模型配置与书签。","部分已有样稿"],
 ["P3","设置中心","主题预览、偏好开关、模型与运行环境列表。","待设计"],
 ["P4","批量与任务","队列、预设、进度与结果交付。","部分已有样稿"],
 ["P5","工作台与工程","首次使用、素材分流、最近工程与继续编辑。","已有功能待评审"]
];
const notes={
 match:"展开处理选项，切换换行来源和 Markdown 清理开关。点击齿轮入口可查看断句与保留符号设置。",
 empty:"空态沿用拖放入口和吉祥物。选好媒体后核对音轨及 SRT 输出。",
 ready:"在「整合后」点击「转写模型」右侧的「配置」，可切换服务、模型和语言，调整热词或上下文。展开「转写配置」可调整预览、频谱、说话人配色，或开启快速测试和调试模式。修改后可更新预设或另存。",
 nokey:"在「整合后」点击「转写模型」右侧的「配置」会打开模型侧栏并聚焦密钥输入框。仅使用虚构值。",
 running:"样例约 29 秒。收起底部进度面板仍可查看当前阶段和用时。进度线按执行顺序显示，关键帧在后台并行生成。点「重置场景」可重播。",
 done:"「整合后」收起结果仍可查看日志、转写下一个或重新生成。预估转写费仅按本次模拟转写用量计算，不含 AI 后处理。",
 sheet:"配置抽屉复用工具箱表单，支持上一步、下一步和返回转写。",
 postprocess:"点击进度面板上的步骤名定位到当前行，展开该行查看本次配置和用时。面板收起后仍可定位，重置场景可重播四步演示。",
 batch:"添加文件或拖动排序，直接选用当前转写配置或识别预设。本次选择不改动转写页。",
 queue:"示例停在第二个文件的识别阶段。停止后可重新选择配置并开始批量转写。",
 projects:"搜索或管理最近工程。点击「打开空白编辑器」后可拖入工程或字幕，也可以点击最近工程继续。",
 settings:"「通用 → 最近工程」可设置是否在打开编辑器时恢复上次编辑的工程，默认开启。此偏好在当前对照稿窗口内有效。",
 onboarding:"当前版使用当前工作树引导，整合后保留评审引导。可在演示中模拟验证失败。",
};
const previousScenes=new Set(["empty","ready","done","batch","projects","ocr","ai5","burn"]);
let version="integrated";
const cached=new Map();
let reopenLast=true;
for(const [id,label] of scenes)$("scene").add(new Option(label,id));
const linkedPanel=()=>["#models","#presets","#options","#config","#terms","#api","#subtitles","#editor","#blank","#editor-settings"].includes(location.hash)?location.hash.slice(1):"";
const linkedScene=()=>{
 if(linkedPanel())return ({subtitles:"projects",blank:"projects",editor:"empty","editor-settings":"settings"})[linkedPanel()]||"ready";
 const hash=location.hash.replace(/^(#(?:running|postprocess|done))-(?:top|compact|bottom)$/,"$1");
 return ["#onboarding","#match","#ocr","#empty","#ready","#nokey","#sheet","#running","#postprocess","#done","#batch","#queue","#projects"].includes(hash)?hash.slice(1):"";
};
$("scene").value=linkedScene()||"ready";
function supported(v,scene){
 if(scene==="postprocess")return v==="integrated";
 if(v==="previous")return previousScenes.has(scene);
 return v!=="early"||!["onboarding","workbench","match"].includes(scene);
}
function render(force=false,open=""){
 const scene=$("scene").value,theme=$("theme").value;
 $("theme").disabled=version==="previous";
 $("theme").hidden=version==="previous";
 $("fixedTheme").hidden=version!=="previous";
 $("theme").title=version==="previous"?"之前的设计稿使用固定深色主题":"";
 const supportedHere=supported(version,scene);
 for(const button of document.querySelectorAll("[data-version]"))button.setAttribute("aria-pressed",String(button.dataset.version===version));
 for(const [key,entry] of cached)entry.frame.hidden=key!==version || !supportedHere;
 $("fallback").hidden=supportedHere;
 $("choices").replaceChildren();
 if(!supportedHere){
   for(const [id,label] of scenes.filter(([id])=>supported(version,id))){
     const item=document.createElement("button");item.textContent=label;item.onclick=()=>{ $("scene").value=id;render() };$("choices").append(item);
   }
   return;
 }
 let entry=cached.get(version);
 if(entry && (entry.scene!==scene || force)){
   entry.frame.remove();cached.delete(version);entry=null;
 }
 if(!entry){
   const frame=document.createElement("iframe");
   frame.title=document.querySelector('[data-version="'+version+'"]').textContent;
   frame.setAttribute("sandbox",version==="previous"?"allow-scripts allow-downloads":"allow-scripts");
   const opensPanel=version==="integrated" && (scene==="sheet" || ["models","terms","presets","api","editor","blank"].includes(open));
   frame.addEventListener("load",()=>frame.contentWindow.postMessage({theme:$("theme").value},"*"));
   $("stage").append(frame);entry={frame,opensPanel};cached.set(version,entry);
 }
 entry.frame.hidden=false;
 if(entry.scene!==scene || force){
   const compact=location.hash==="#"+scene+"-compact";
   const options=JSON.stringify({scene,theme,version,open,compact,reopenLast});
   const initial=scene==="empty"?"transcribe":scene;
   entry.frame.srcdoc=pages[version].replace("<head>",()=>"<head><script>window.reviewOptions="+options+"<\/script>")
    .replace("/*INITIAL_ROUTE*/",()=>JSON.stringify(initial));
   entry.scene=scene;
 }else entry.frame.contentWindow.postMessage({theme},"*");
}
document.querySelectorAll("[data-version]").forEach(button=>button.onclick=()=>{version=button.dataset.version;render()});
$("scene").onchange=()=>render(true);
$("replay").onclick=()=>render(true);
$("theme").onchange=()=>render();
$("width").onchange=()=>{ $("stage").style.maxWidth=$("width").value || "none" };
function showInfo(progress){
 const dialog=$("info"),scene=$("scene").value;
 $("infoTitle").textContent=progress?"实施进度":"改动说明 · "+$("scene").selectedOptions[0].text;
 $("description").textContent=progress?"每批设计确认后，再进入正式 Launcher 实施和验收。":notes[scene]||batches[scene==="settings"||scene==="llm"||scene==="runtime"?3:scene==="batch"?4:scene==="projects"||scene==="workbench"?5:2][2];
 $("ledger").hidden=!progress;
 $("probeRow").hidden=progress||scene!=="onboarding"||version!=="integrated";
 dialog.showModal();
}
for(const [batch,title,summary,status] of batches){
 const row=$("ledger").insertRow();for(const value of [batch+" · "+title,summary,status])row.insertCell().textContent=value;
}
$("notes").onclick=()=>showInfo(false);
$("progress").onclick=()=>showInfo(true);
$("dismiss").onclick=()=>$("info").close();
$("rejectProbe").onchange=()=>cached.get("integrated")?.frame.contentWindow.postMessage({rejectProbe:$("rejectProbe").checked},"*");
window.addEventListener("message",event=>{
 // A hidden preview can finish while the other version is on screen.
 const entry=[...cached.values()].find(item=>event.source===item.frame.contentWindow);
 if(entry && scenes.some(([id])=>id===event.data?.observedScene)){
   entry.scene=event.data.observedScene;
   if(entry===cached.get(version) && !entry.frame.hidden)$("scene").value=entry.scene;
 }
 if(event.source!==cached.get("integrated")?.frame.contentWindow)return;
 if(typeof event.data?.reviewReopenLast==="boolean")reopenLast=event.data.reviewReopenLast;
 // 沙箱会阻止弹层自动聚焦。等内容就绪后把键盘交给页面，支持直接按 Esc。
 if(event.data?.reviewReady && entry?.opensPanel && !entry.frame.hidden)entry.frame.contentWindow.focus();
 if(event.data==="guide-rejected")$("rejectProbe").checked=false;
 if(event.data?.reviewReady && $("rejectProbe").checked)$("rejectProbe").onchange();
});
window.addEventListener("hashchange",()=>{if(linkedScene()){version="integrated";$("scene").value=linkedScene();render(true,linkedPanel())}});
render(false,linkedPanel());
