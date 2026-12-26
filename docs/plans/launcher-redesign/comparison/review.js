const pages=REVIEW_PAGES;
const $=id=>document.getElementById(id);
const toolScenes=[
  ["match","文稿修正"],["replace","固定替换"],["ocr","OCR 去重"],["timestamps","生成时间码"],
  ["combo","AI 组合处理"],["ai4","口播整理"],["ai5","AI 校对"],["ai6","重新断句"],["ai7","翻译"],["ai8","自定义"],
  ["script","文稿匹配"],["burn","烧录字幕"],["takes","口播对齐"],["audio","提取音频"],["wave","生成波形"]
];
const scenes=[
  ["empty","未选择文件"],["ready","已选择文件"],["nokey","缺少密钥"],["sheet","配置处理步骤"],
  ["running","转写中"],["postprocess","后处理中"],["done","已完成"],["batch","批量队列"],["queue","批量处理中"],
  ...toolScenes,["settings","通用设置"],
  ["runtime","运行环境"],["llm","AI 模型设置"],["projects","工程"],["workbench","工作台"],["startup","按启动设置打开"],["onboarding","新手引导"]
];
const batches=[
 ["P0","评审工具","四版切换、场景直达、明暗主题和窗口宽度。","本地工具"],
 ["P1","转写","转写页和任务进度已进入正式源码（d764e95d4）。已补齐固定替换、人工核验开关，仍待整体验收。","已实现，待验收"],
 ["P2","工具箱与 AI 处理","正式版已有独立导航、书签、选项组、AI 配置抽屉和双栏开关。「处理字幕」可回选原稿或结果，「AI 模型」按任务记忆并单独显示密钥状态。校对对照和接续翻译暂用静态示例。","部分已实现"],
 ["P3","设置中心","已接入通用、断句与标点、AI 模型、运行环境和关于与支持。可切换主题和缩放，重置断句参数，查看模型验证状态与依赖清单。","待整体验收"],
 ["P4","批量与任务","正式版已接入队列排序、时长、批量预设和逐文件进度。可打开字幕、工程及批量报告，或只重试失败项。","已实现，待验收"],
 ["P5","工作台与工程","工作台分流、最近工程、内嵌工程选择和恢复上次编辑均已接入。没有原片也可打开字幕。","已实现，待验收"]
];
const notes={
 match:"切换换行来源和 Markdown 清理开关。点击齿轮入口可查看断句与保留符号设置。",
 ai5:"切换输入或模型，试跑校对，再用校对稿继续翻译。关闭「在转写页显示」也会停用该自动步骤。所有文件和结果均为示例。",
 replace:"在工具箱和 AI 处理之间切换，核对所选字幕是否保留。媒体工具使用单独的输入。",
 combo:"沿用当前组合处理表单，检查步骤选择和模型入口。此轮只模拟校对与翻译的结果。",
 ai7:"切换目标语言后试跑翻译。可选择原稿或本次校对生成的示例稿。",
 empty:"空态沿用拖放入口和吉祥物。选好媒体后核对音轨及 SRT 输出。",
 ready:"在「整合后」点击「转写模型」右侧的「配置」，可切换服务、模型和语言，调整热词或上下文。展开「转写配置」可调整预览、频谱、说话人配色，或开启快速测试和调试模式。修改后可更新预设或另存。",
 nokey:"在「整合后」点击「转写模型」右侧的「配置」会打开模型侧栏并聚焦密钥输入框。仅使用虚构值。",
 running:"样例约 29 秒。收起底部进度面板仍可查看当前阶段和用时。进度线按执行顺序显示，关键帧在后台并行生成。点「重置场景」可重播。",
 done:"「整合后」收起结果仍可查看日志、转写下一个或重新生成。预估转写费仅按本次模拟转写用量计算，不含 AI 后处理。",
 sheet:"配置抽屉复用工具箱表单，支持上一步、下一步和返回转写。",
 postprocess:"点击进度面板上的步骤名定位到当前行，展开该行查看本次配置和用时。面板收起后仍可定位，重置场景可重播四步演示。",
 batch:"两版使用相同的三份示例。拖动手柄或按 ↑ ↓ 排序，切换本次识别预设。选择「当前 Launcher」可体验正式界面。",
 queue:"示例停在第二个文件的识别阶段。「当前 Launcher」的进度按处理阶段显示。停止后可重新选择配置，再次开始会提示是否跳过已完成的文件。",
 projects:"两版使用相同的 12 条示例记录。试试搜索、重新定位、展开最近工程或输入工程路径。「整合后」还可预览编辑器交接。",
 settings:"试试三张主题色板和界面缩放。切换启动页后，选择「按启动设置打开」查看效果。正式 Launcher 和编辑器共享恢复偏好。对照页只模拟设置，不会改动本机记录。",
 llm:"切换供应商，试试模型框旁的「获取列表」。修改参数后，留意右上角的验证状态。此页使用离线演示数据。",
 runtime:"查看四类组件的状态。展开 OCR 或本地模型支持可管理路径、重新扫描，点对齐模型的「管理」可查看模型列表。",
 startup:"模拟普通启动。可在「设置 → 通用」选择工作台或转写。指定其他场景时仍直接进入该场景。",
 onboarding:"当前版使用当前工作树引导，整合后保留评审引导。可在演示中模拟验证失败。",
};
const previousScenes=new Set(["empty","ready","done","batch","projects","ocr","ai5","burn"]);
const linkedVersion=()=>new URLSearchParams(location.search).get("version")==="current"?"current":"integrated";
let version=linkedVersion();
const cached=new Map();
let parkedDraft=null;
let reopenLast=true;
let startupPage="transcribe";
for(const [id,label] of scenes)$("scene").add(new Option(label,id));
const linkedPanel=()=>["#models","#presets","#options","#config","#terms","#api","#subtitles","#editor","#blank","#editor-settings"].includes(location.hash)?location.hash.slice(1):"";
const linkedScene=()=>{
 if(linkedPanel())return ({subtitles:"projects",blank:"projects",editor:"empty","editor-settings":"settings"})[linkedPanel()]||"ready";
 const hash=location.hash.replace(/^(#(?:running|postprocess|done))-(?:top|compact|bottom)$/,"$1");
 return scenes.some(([id])=>hash==="#"+id)?hash.slice(1):"";
};
$("scene").value=linkedScene()||"ready";
function supported(v,scene){
 if(toolScenes.some(([id])=>scene===id) && !previousScenes.has(scene))return ["current","integrated"].includes(v);
 if(scene==="postprocess")return v==="integrated";
 if(v==="previous")return previousScenes.has(scene);
 return v!=="early"||!["onboarding","workbench","startup"].includes(scene);
}
function render(force=false,open="",resume=null){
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
 if(version==="integrated" && !resume && (force || entry?.scene!==scene)){
   parkedDraft?.frame.remove();
   parkedDraft=null;
 }
 if(entry && (entry.scene!==scene || force || (scene==="startup" && entry.startupPage!==startupPage))){
   entry.frame.remove();cached.delete(version);entry=null;
 }
 if(!entry){
   const frame=document.createElement("iframe");
   frame.title=document.querySelector('[data-version="'+version+'"]').textContent;
   frame.setAttribute("sandbox",version==="previous"?"allow-scripts allow-downloads":"allow-scripts");
   const opensPanel=version==="integrated" && (scene==="sheet" || ["models","terms","presets","api","editor","blank"].includes(open));
   frame.addEventListener("load",()=>frame.contentWindow.postMessage({theme:$("theme").value},"*"));
   $("stage").append(frame);entry={frame,opensPanel,resume,startupPage};cached.set(version,entry);
 }
 entry.frame.hidden=false;
 if(entry.scene!==scene || force){
   const compact=location.hash==="#"+scene+"-compact";
   const options=JSON.stringify({scene,theme,version,open,compact,reopenLast,startupPage});
   const initial=scene==="empty"?"transcribe":scene;
    const toolDemo=version==="integrated" && toolScenes.some(([id])=>scene===id);
    let source=toolDemo?pages.p2:pages[version];
    // The current Launcher already ships its AI navigation.
    if(version==="integrated" && !toolDemo){
      source=source.replace(/<button id="navToolbox"[^>]*>.*?<\/button>/,button=>button+`
        <button id="navAI" type="button" class="nav-item">
          <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M10 5C11.3 10.7 12.3 11.7 18 13C12.3 14.3 11.3 15.3 10 21C8.7 15.3 7.7 14.3 2 13C7.7 11.7 8.7 10.7 10 5Z"/>
            <path d="M19 2v6m-3-3h6"/>
          </svg>
          <span data-i18n="workspace_nav_ai">AI</span>
        </button>`);
    }
    entry.frame.srcdoc=source.replace("<head>",()=>"<head><script>window.reviewOptions="+options+"<\/script>")
    .replace("/*INITIAL_ROUTE*/",()=>JSON.stringify(initial));
   entry.scene=scene;
 }else entry.frame.contentWindow.postMessage({theme,startupPage,...resume},"*");
}
document.querySelectorAll("[data-version]").forEach(button=>button.onclick=()=>{version=button.dataset.version;render()});
$("scene").onchange=()=>render(true);
$("replay").onclick=()=>render(true);
$("theme").onchange=()=>render();
$("width").onchange=()=>{ $("stage").style.maxWidth=$("width").value || "none" };
function showInfo(progress){
 const dialog=$("info"),scene=$("scene").value;
 $("infoTitle").textContent=progress?"实施进度":"改动说明 · "+$("scene").selectedOptions[0].text;
 $("description").textContent=progress?"「当前 Launcher」使用本次构建的正式界面，「整合后」保留设计参照。两版均为离线演示。":notes[scene]||batches[scene==="settings"||scene==="llm"||scene==="runtime"?3:scene==="batch"?4:scene==="projects"||scene==="workbench"?5:2][2];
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
 if(entry && !entry.frame.hidden && ["transcribe","workbench"].includes(event.data?.reviewStartupPage)){
   startupPage=event.data.reviewStartupPage;
   return;
 }
 if(entry && entry===cached.get("integrated") && !entry.frame.hidden && event.data?.reviewNav){
   const {reviewNav,scene,visibleSteps}=event.data;
   if(!scenes.some(([id])=>id===scene) || !Array.isArray(visibleSteps))return;
   entry.frame.hidden=true;
   cached.delete("integrated");
   if(parkedDraft)cached.set("integrated",parkedDraft);
   $("scene").value=parkedDraft?.scene || scene;
   parkedDraft=entry;
   render(false,"",{reviewNav,visibleSteps});
   return;
 }
 if(entry && scenes.some(([id])=>id===event.data?.observedScene)){
   entry.scene=event.data.observedScene;
   if(entry===cached.get(version) && !entry.frame.hidden)$("scene").value=entry.scene;
 }
 if(event.source!==cached.get("integrated")?.frame.contentWindow)return;
 if(event.data?.reviewReady && entry.resume){
   entry.frame.contentWindow.postMessage(entry.resume,"*");
   entry.resume=null;
 }
 if(typeof event.data?.reviewReopenLast==="boolean")reopenLast=event.data.reviewReopenLast;
 // 沙箱会阻止弹层自动聚焦。等内容就绪后把键盘交给页面，支持直接按 Esc。
 if(event.data?.reviewReady && entry?.opensPanel && !entry.frame.hidden)entry.frame.contentWindow.focus();
 if(event.data==="guide-rejected")$("rejectProbe").checked=false;
 if(event.data?.reviewReady && $("rejectProbe").checked)$("rejectProbe").onchange();
});
window.addEventListener("hashchange",()=>{if(linkedScene()){version=linkedVersion();$("scene").value=linkedScene();render(true,linkedPanel())}});
render(false,linkedPanel());
