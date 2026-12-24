const pages=REVIEW_PAGES;
const $=id=>document.getElementById(id);
const scenes=[
  ["empty","未选择文件"],["ready","已选择文件"],["nokey","缺少密钥"],["sheet","配置处理步骤"],
  ["running","转写中"],["done","已完成"],["batch","批量队列"],["queue","批量处理中"],
  ["ai5","AI 校对"],["ocr","OCR 去重"],["burn","烧录字幕"],["settings","通用设置"],
  ["runtime","运行环境"],["llm","AI 模型设置"],["projects","工程"],["workbench","工作台"],["onboarding","新手引导"]
];
const batches=[
 ["P0","评审工具","四版切换、场景直达、明暗主题和窗口宽度。","本地工具"],
 ["P1","转写","评审媒体摘要、预设、步骤顺序、底栏及状态切换。","设计待确认"],
 ["P2","工具箱与 AI 处理","沿用已有交互样稿，评审共享输入、模型配置与书签。","部分已有样稿"],
 ["P3","设置中心","主题预览、偏好开关、模型与运行环境列表。","待设计"],
 ["P4","批量与任务","队列、恢复、中断、部分成功与结果交付。","待设计"],
 ["P5","工作台与工程","首次使用、素材分流、最近工程与继续编辑。","已有功能待评审"]
];
const notes={
 empty:"空态沿用拖放入口和吉祥物。选好媒体后核对音轨及 SRT 输出。",
 ready:"在「整合后」点击「转写模型」右侧的「配置」，可切换服务、模型和语言，调整热词或上下文。展开「转写配置」可调整预览、频谱、说话人配色，或开启快速测试和调试模式。修改后可更新预设或另存。",
 nokey:"在「整合后」点击「转写模型」右侧的「配置」会打开模型侧栏并聚焦密钥输入框。仅使用虚构值。",
 running:"默认样例约 28 秒，依次模拟准备、上传、排队、转写、整理时间码、生成波形、写入和固定替换。可随时停止，或点「重置场景」重播。",
 done:"查看工程和字幕产物，尝试转写下一个。样例统计由场景提供。",
 sheet:"配置抽屉复用工具箱表单，支持上一步、下一步和返回转写。",
 queue:"三条文件分别演示完成、运行和等待。批量布局排在 P4。",
 onboarding:"当前版使用当前工作树引导，整合后保留评审引导。可在演示中模拟验证失败。",
};
const previousScenes=new Set(["empty","ready","done","batch","projects","ocr","ai5","burn"]);
let version="integrated";
const cached=new Map();
for(const [id,label] of scenes)$("scene").add(new Option(label,id));
const linkedPanel=()=>["#models","#presets","#options","#config","#terms"].includes(location.hash)?location.hash.slice(1):"";
const linkedScene=()=>linkedPanel()?"ready":["#onboarding","#ocr","#running"].includes(location.hash) ? location.hash.slice(1) : "";
$("scene").value=linkedScene()||"ready";
function supported(v,scene){
 if(v==="previous")return previousScenes.has(scene);
 return v!=="early"||!["onboarding","workbench"].includes(scene);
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
   frame.addEventListener("load",()=>frame.contentWindow.postMessage({theme:$("theme").value},"*"));
   $("stage").append(frame);entry={frame};cached.set(version,entry);
 }
 entry.frame.hidden=false;
 if(entry.scene!==scene || force){
   const options=JSON.stringify({scene,theme,version,open});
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
 if(event.data==="guide-rejected")$("rejectProbe").checked=false;
 if(event.data?.reviewReady && $("rejectProbe").checked)$("rejectProbe").onchange();
});
window.addEventListener("hashchange",()=>{if(linkedScene()){version="integrated";$("scene").value=linkedScene();render(true,linkedPanel())}});
render(false,linkedPanel());
