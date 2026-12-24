import {buildPrevious} from './previous.mjs';
import {buildLauncher} from '../../../../scripts/build-launcher.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const dir='docs/plans/launcher-redesign/comparison/', base='web/launcher/', read=p=>readFileSync(p,'utf8'), local=p=>read(dir+p).replaceAll('\r\n','\n');
const out='.artifacts/launcher-comparison/';
mkdirSync(out,{recursive:true});
const write=(file,t)=>writeFileSync(out+file,t.replaceAll('\r\n','\n'));
const replace=(s,key,x)=>{if(s.split(key).length!==2)throw Error(key);return s.replace(key,()=>x)};
const original=read(base+'index.html'), css=read(base+'launcher.css');
const prototype=read(dir+'../prototype.html');
async function launcherPage(integrated) {
const {code}=await buildLauncher(process.cwd(),{transform(file,s){
 if(file==='launcher/boot/launcher-wiring.js'){
  return s+'\n'+local('scenes.js')+(integrated?'\n'+local('recognition.js')+'\n'+local('transcribe.js'):'');
 }
 if(!integrated)return s;
 if(file==='launcher/boot/launcher-workflow-ui.js'){
  s=replace(s,'t(expanded ? "redesign_collapse_settings" : "redesign_expand_settings")','expanded ? "收起" : "展开"');
  const marker='    fillSummary($("recognitionSummary"), summary);';
  s=replace(s,marker,`    if (isCustomOpenAiModel()) summary[1] = {text:$("openaiModel").value.trim() || "未填写模型名"};
    const service = summary.slice(0,2);
    if (current.supportsLanguage !== false && languageValue()) {
      const names = [...$("language").selectedOptions].map(option => option.text.split(" / ")[0]);
      service.push({text:names.length > 2 ? names.length + " 种语言" : names.join("、"),title:names.join("、")});
    }
    if (keyRequired) service.push(summary.at(-1));
    const distinct = summary[0].text !== summary[1].text;
    if (!distinct) { service.splice(1,1); summary.splice(1,1); }
    const node = $("recognitionSummary");
    fillSummary(node,service);
    if (distinct) {
      const pair = document.createElement("span");
      pair.className = "review-service-pair";
      const [vendor,model] = node.children;
      if (!model.title) model.title = model.textContent;
      pair.append(vendor,model);
      node.prepend(pair);
    }`);
 }
 if(file==='launcher/boot/launcher-notify-backend.js'){
  s=replace(s,'launcherWorkflow?.expandRecognition();','$("reviewKeyLink").click();');
 }
 if(file==='launcher/forms/launcher-key-probe.js'){
  s=replace(s,'keyProbeMessage(id, keyProbeOutcome);',
    'keyProbeOutcome.startsWith("probe_success") ? "模拟测试成功，示例密钥仅在当前场景生效。" : keyProbeMessage(id, keyProbeOutcome);');
 }
 if(file==='launcher/presets/launcher-presets.js'){
  const load='async function loadSelectedAsrPreset() {';
  s=replace(s,load,load+'\n  if (!await confirmReviewPresetChange()) return;');
  s=replace(s,'void createPresetFromForm();','openReviewSaveAs();');
 }
 if(file==='launcher/forms/launcher-media-form.js'){
  const marker='function audioTrackOptionLabel(track) {';
  s=replace(s,marker,marker+'\n  if (track.reviewLabel) return track.reviewLabel;');
 }
 if(file==='shared/tooltip.js'){
  // 原生对话框和弹出菜单位于浏览器顶层。让提示跟随触发元素所在的层。
  s=replace(s,'    target = element;',`    const host = element.closest('dialog, [popover]') || document.body;
    if (host !== root.parentElement) host.append(root);
    target = element;`);
  s=replace(s,"    document.addEventListener('pointerover', onPointerOver, true);",`    document.addEventListener('beforetoggle', event => {
      if (event.newState !== 'closed') return;
      const host = event.target;
      if (host.contains(target) || host.contains(pendingTarget)) hideNow();
      if (root.parentElement === host) document.body.append(root);
    }, true);
    document.addEventListener('pointerover', onPointerOver, true);`);
  // 仅在整合稿显示提示前判断，宽度或文案变化后按当前布局重新检查。
  const marker='    const text = currentTitleText(element);';
  s=replace(s,marker,marker+`
    const label = element.matches('.nav-item') ? element.querySelector('span[data-i18n]') : element;
    if (text && label && !label.childElementCount && label.innerText?.trim() === text.trim()) {
      const rect = label.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1 && label.scrollWidth <= label.clientWidth
          && label.scrollHeight <= label.clientHeight) return hideNow();
    }`);
 }
 if(file==='launcher/boot/launcher-mock-api.js'){
  s=replace(s,'test_and_save_asr_settings: async () => ({ ok: false, errorCode: "probe_demo" }),',local('guide-probe.js'));
 }
 if(file==='launcher/boot/launcher-onboarding.js') {
  s=local('guide.js');
 }
 if(file==='launcher/i18n/launcher-strings.js'){
  const words=JSON.parse(local('labels.json'));
  for(const [i,label] of ['查看内置提示词','View built-in prompt'].entries()){
   const marker='redesign_builtin_prompt: "' +label+ '",';
   s=replace(s,marker,marker+'\n  '+Object.entries(words).map(([k,v])=>k+': '+JSON.stringify(v[i])+',').join('\n  '));
  }
 }
 if(file==='launcher/postprocess.js'){
  // 输入框下只解释免密钥的情况，AI 处理页只显示配置状态。
  s=replace(s,'t("toolbox_key_loaded").replace("{key}", item.maskedApiKey)','t("redesign_key_ready")');
  s=replace(s,'t("toolbox_key_empty")','t("redesign_key_missing")');
  const keyStatus='$("llmKeyStatus").textContent = keyStatus;';
  s=replace(s,keyStatus,keyStatus+'\n    $("llmKeyStatus").hidden = item.apiKeyRequired !== false || !!item.maskedApiKey;');
  s=replace(s,'.toolbox-tab:not(.hidden):not(:disabled)', '.toolbox-tab:not(.hidden):not(.off-workspace):not(:disabled)');
 }
 if(file==='launcher/boot/launcher-postprocess-ui.js'){
  // 等抽屉滑出再归还工具箱，避免只剩空壳。直接跳转工具箱时仍同步交还。
  s=replace(s,'  function close({ focus = true } = {}) {',`  function close({ focus = true } = {}) {
    if (!currentStep) return;
    const sheet = $("postprocessSheet");
    sheet.classList.remove("open");
    $("postprocessScrim").classList.remove("open");
    const slide = focus && sheet.getAnimations().find(a => a.transitionProperty === "transform");
    if (!slide) return finishClose({focus});
    if (sheet.inert) return;
    sheet.inert = true;
    const finish = () => {
      sheet.inert = false;
      if (!sheet.classList.contains("open")) finishClose({focus});
    };
    slide.finished.then(finish, finish);
  }
  function finishClose({focus}) {`);
  s=replace(s,'  function refresh() {',local('controls.js')+'\n'+local('workspace.js')+'\n  function refresh() {');
  s=replace(s,'targetField.querySelector("label").textContent = tr("auto_translate_target");','targetField.querySelector("label").textContent = tr("auto_translate_target");\n    renderWorkspace();');
 }
 return s;
}});
const styles=css.slice(css.indexOf('.tune .choices {'),css.indexOf('}',css.indexOf('.tune .choices button[aria-pressed=true]'))+1).replaceAll('.tune .choices','.revised #pageToolbox .choices').replace('var(--accent-soft)','var(--accent-tint)');
const rules=integrated?[styles,local('changes.css'),local('guide.css'),local('transcribe.css'),local('recognition.css')].join('\n'):'';
const startup=local('storage.js')+'\n'+local('live-bridge.js');
// The sandbox blocks page-load autofocus. expandServer focuses this field on opening the dialog.
let app=original.replace('id="jsonPath" autofocus','id="jsonPath"').replace('<head>','<head><script>'+startup+'</script>').replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,path)=>'<style>'+read(resolve(base,path))+'</style>').replace('</head>',()=>'<style>'+rules+'</style></head>').replace(/<script src="([^"]+)"([^>]*)><\/script>/g,(_,path,attrs)=>'<script'+attrs+'>'+(path.includes('bundle')?code:read(resolve(base,path))).replace(/<\/script/gi,'<\\/script')+'</script>').replaceAll('../../assets/show.webp','data:image/webp;base64,'+readFileSync('assets/show.webp').toString('base64')).replaceAll('../../assets/support-qr.png','data:image/png;base64,'+readFileSync('assets/support-qr.png').toString('base64'));
if(integrated){
 const icons=['film','folder','chev','preset','key'].map(id=>{
   const symbol=prototype.match(new RegExp('<symbol id="i-'+id+'".*?</symbol>'))[0];
   return symbol.replace('id="i-', 'id="review-');
 });
 app=replace(app,'<symbol id="i-check"',icons.join('')+'<symbol id="i-check"');
}
app=app.replace(/src="(artwork\/[\w-]+\.(png|webp))"/g,(_,path,type)=>
 'src="data:image/'+type+';base64,'+readFileSync(resolve(base,path)).toString('base64')+'"');
return app.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; img-src data: blob:; object-src \'none\'">');
}
const earlyDir=resolve(dir,'..');
const early=prototype
 .replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,path)=>'<style>'+read(resolve(earlyDir,path))+'</style>')
 .replace(/src="\.\.\/\.\.\/\.\.\/assets\/([^"]+)"/g,(_,name)=>'src="data:image/'+name.split('.').pop()+';base64,'+readFileSync(resolve('assets',name)).toString('base64')+'"')
 .replace('<script src="prototype.js"></script>',()=>'<script>'+read(resolve(earlyDir,'prototype.js'))+'</script><script>'+local('early-bridge.js')+'</script>')
 .replace('</head>','<style>body{padding:0;display:block}.proto-bar,.titlebar,.note{display:none}.window{width:100%;height:100dvh;border-radius:0;box-shadow:none}</style></head>');
const pages={current:await launcherPage(false),early,previous:await buildPrevious(read,local,replace),integrated:await launcherPage(true)};
const revision=execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
const json=JSON.stringify(pages).replaceAll('<','\\u003c');
const shell=local('review.html').replace('/* REVIEW_SCRIPT */',()=>local('review.js'));
const hash=createHash('sha256').update(json).update(shell).digest('hex').slice(0,9);
const ui=shell.replace('REVIEW_PAGES',()=>json).replace('REVISION',revision+' · '+hash);
write('launcher-review.html',ui);
write('launcher-welcome.html','<!doctype html><meta charset="utf-8"><title>MAW · 新手引导</title><meta http-equiv="refresh" content="0;url=launcher-review.html#onboarding"><a href="launcher-review.html#onboarding">打开新手引导</a>\n'.trimEnd());
write('launcher-ocr.html',local('ocr.html.in'));
console.log(out+'launcher-review.html',revision,hash)
