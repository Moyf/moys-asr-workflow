import {buildPrevious} from './previous.mjs';
import {buildLauncher} from '../../../../scripts/build-launcher.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const dir='docs/plans/launcher-redesign/comparison/', read=p=>readFileSync(p,'utf8'), local=p=>read(dir+p).replaceAll('\r\n','\n');
const out='.artifacts/launcher-comparison/';
mkdirSync(out,{recursive:true});
const write=(file,t)=>writeFileSync(out+file,t.replaceAll('\r\n','\n'));
const replace=(s,key,x)=>{if(s.split(key).length!==2)throw Error(key);return s.replace(key,()=>x)};
// P1 的历史对照依赖迁移前的 DOM。只提取当时的构建输入，不切换工作树。
const snapshot=out+'p1-097ffe9aa';
mkdirSync(snapshot,{recursive:true});
const archive=execFileSync('git',['archive','097ffe9aa1c725995df5830db24137f959482896',
 'web/launcher','web/shared','web/launcher-scripts.txt','web/launcher-modules.json',
 'scripts/build-launcher.mjs','scripts/build-shared.mjs','package.json','pnpm-lock.yaml'],{maxBuffer:32*1024*1024});
execFileSync('tar',['-xf','-','-C',snapshot],{input:archive});
const historical=p=>read(p.startsWith('web/')?resolve(snapshot,p):p);
const prototype=read(dir+'../prototype.html');
// Only the historical snapshot needs the old navigation and choice adapters.
const workspaceStyles=[local('navigation.css'),local('changes.css'),read('web/launcher/choices.css'),local('choices.css')].join('\n');
// The P1 drawer still uses the snapshot's localized Markdown hint.
const plainHighlight=s=>s.replaceAll(' ==高亮== ','高亮').replaceAll('==highlight==','highlight').replaceAll('==ハイライト== ','ハイライト');
async function launcherPage(variant) {
const integrated=variant==='integrated', p2=variant==='p2';
const root=integrated?snapshot:process.cwd();
const base=resolve(root,'web/launcher');
let original=read(resolve(base,'index.html'));
// P1 保留旧转写流程，设置页直接取正式版的表单、偏好控件与样式。
const livePart=(file,pattern)=>read('web/'+file).match(pattern)[0];
let liveStyles='';
if(integrated){
  original=plainHighlight(original);
  const live=read('web/launcher/index.html');
  const logo=live.match(/<img class="workbench-logo"[^>]+>/)[0];
  const panels=/<section id="settingsGeneralPanel"[\s\S]*?<section id="settingsAboutPanel"[\s\S]*?<\/section>/;
  const bench='<div class="page-scroll workbench">';
  original=replace(original,bench,bench+'\n'+logo);
  const settings=live.match(panels)[0];
  original=replace(original,original.match(panels)[0],settings);
  const icons=[...live.matchAll(/<symbol id="(i-[\w-]+)"[^>]*>[\s\S]*?<\/symbol>/g)]
    .filter(([,id])=>settings.includes('href="#'+id+'"')&&!original.includes('<symbol id="'+id+'"'))
    .map(([symbol])=>symbol);
  original=replace(original,'<symbol id="i-folder"',icons.join('\n')+'<symbol id="i-folder"');
  const css=read('web/launcher/launcher.css');
  liveStyles=[
    css.match(/^\.settings-scroll \{[^}]+\}/m)[0],
    css.match(/^\.settings-page \.settings-panel \{[\s\S]*?(?=^\/\* Keep preset actions)/m)[0],
    css.match(/^\.check-field input\.auto-head-switch \{[^}]*\}/m)[0],
    css.match(/\.media-drop-bubble::after \{[^}]*\}/)[0],
    css.match(/^:root #postprocessSheetSteps [\s\S]*?(?=^\.postprocess-sheet-pane )/m)[0],
    css.match(/\.workbench-logo \{[\s\S]*?(?=\.workbench-grid \{)/)[0]
  ].join('\n');
}
const {code}=await buildLauncher(root,{transform(file,s){
 if(integrated && file.startsWith('launcher/i18n/')){
  s=plainHighlight(s);
  // Keep the snapshot's transcription copy. Pick up the settings strings in each locale.
  const current=read('web/'+file);
  const appearance=/^ *"?settings_appearance"?: .+?[\s\S]*?^ *"?theme_system"?: .+$/gm;
  const preferences=[
    'show_rare_langs','stickers_explain','settings_llm','settings_llm_hint','settings_punctuation_title',
    'segmentation_hint','llm_get_models','llm_base_url_hint','llm_local_model_hint','settings_ocr_hint'
  ].map(key=>new RegExp('^ *"?'+key+'"?: .+$','gm'));
  for(const pattern of [appearance,...preferences]){
    const groups=current.match(pattern)||[];
    if(groups.length!==(s.match(pattern)||[]).length)throw Error('Settings locale mismatch: '+file);
    s=s.replace(pattern,()=>groups.shift());
  }
 }
 if(integrated && ['launcher/boot/launcher-workbench.js','launcher/forms/launcher-prefs-zoom.js','launcher/local/launcher-local-models.js','launcher/boot/launcher-release-updates.js'].includes(file))return read('web/'+file);
 if(integrated && file==='launcher/boot/launcher-theme-bridge.js'){
  const apply=/function applyTheme\(\)[\s\S]*?(?=function setTheme)/;
  s=replace(s,s.match(apply)[0],livePart(file,apply));
 }
 if(integrated && file==='launcher/boot/launcher-notify-backend.js'){
  const runtime=livePart(file,/\$\("manageAlignmentModels"\)\.addEventListener[\s\S]*?\$\("ffmpegPath"\)\.focus\(\);\n}\);/);
  s=replace(s,s.match(/^\$\("changeFfmpeg"\)\.addEventListener.+/m)[0],runtime);
  const split=livePart(file,/const segmentationInputs = [\s\S]*?(?=\$\("testRun"\)\.addEventListener)/);
  s=replace(s,s.match(/^\["gapSplit", "minLen".+\n/m)[0],split);
  const controls=livePart(file,/\$\("interfaceLanguage"\)\.addEventListener[\s\S]*?(?=\$\("themeLight"\)\.addEventListener)/);
  s=replace(s,s.match(/document\.querySelectorAll\("\[data-ui-language\]"\)[\s\S]*?(?=\$\("themeLight"\)\.addEventListener)/)[0],controls);
 }
 if(integrated && file==='launcher/forms/launcher-provider-language.js'){
  const language=livePart(file,/\$\("interfaceLanguage"\)\.value = state\.langPreference;/);
  s=replace(s,s.match(/document\.querySelectorAll\("\[data-ui-language\]"\)[\s\S]*?(?=\$\("demoBadge"\)\.textContent)/)[0],language+'\n  ');
 }

 if(file==='launcher/boot/launcher-wiring.js'){
  if(integrated)s=replace(s,'$("openMawe").addEventListener("click", openServerEditor);',
    '$("openMawe").addEventListener("click", () => launcherRuntime.reviewEditor.open());');
  const extras=integrated?['recognition.js','batch-preview.js','projects-preview.js','step-progress.js','task-panel.js','editor-preview.js','transcribe.js']:p2?['p2.js']:[];
  let scenes=local('scenes.js');
  if(integrated){
    const rate=execFileSync(process.argv[2]||'python',['-c',
      'from maw.output_naming import DASHSCOPE_PRICE_PER_SECOND; print(DASHSCOPE_PRICE_PER_SECOND)'],{encoding:'utf8'});
    scenes='const reviewDashScopeRate='+JSON.stringify(Number(rate))+';\n'+scenes;
  }
  return [s,scenes,...extras.map(local)].join('\n');
 }
  if(!integrated && !p2){
    // Give the current picker the same offline relocation and missing-file samples.
    if(file==='launcher/boot/launcher-projects-ui.js')
      return replace(s,'bridge("choose_file", { kind: "json" })','bridge("choose_file", { kind: "json", previousPath: entry.path })');
    if(file==='launcher/boot/launcher-mock-api.js')
      return replace(s,'({ ...entry, exists: true })','({ ...entry, exists: entry.exists !== false })');
    return s;
  }
  if(file==='launcher/i18n/launcher-strings.js'){
   const words=JSON.parse(local('labels.json'));
   for(const [i,label] of ['查看内置提示词','View built-in prompt'].entries()){
    const marker='redesign_builtin_prompt: "' +label+ '",';
    s=replace(s,marker,marker+'\n  '+Object.entries(words).map(([k,v])=>k+': '+JSON.stringify(v[i])+',').join('\n  '));
   }
  }
  if(file==='launcher/boot/launcher-postprocess-ui.js'){
   const workspaceScript=[...(integrated?['choices','workspace']:[]),'controls','frame-navigation'].map(name=>local(name+'.js')).join('\n');
   s=replace(s,'  function refresh() {',workspaceScript+'\n  function refresh() {');
   const target='targetField.querySelector("label").textContent = tr("auto_translate_target");';
   s=replace(s,target,target+(integrated?'\n    renderWorkspace();':'\n    renderControls(!currentStep,ai);\n    launcherRuntime.reviewToolbox?.refresh();'));
  }
  if(integrated && file==='launcher/postprocess.js'){
   // Only pass edited/verified feedback to P1. Its historical drawer still owns the save action.
   const feedback=livePart(file,/  function renderLlmVerification[\s\S]*?(?=  async function loadPostprocessApiKey)/);
   const header=feedback.slice(0,feedback.indexOf('    const toolboxProvider = provider();'));
   s=replace(s,s.match(/  function renderProviderKeyStatus[\s\S]*?(?=    const toolboxProvider = provider\(\);)/)[0],header);
   const edit=livePart(file,/  \$\("llmSettingsSection"\)\.addEventListener\("input"[\s\S]*?\n  }\);/);
   const name='  $("llmCustomDisplayName").addEventListener("input", () => {';
   s=replace(s,name,edit+'\n'+name);
   s=s.replace(/renderProviderKeyStatus\(item\);(?=\s*(?:void loadPostprocessApiKey|renderAutoPostprocessState\(\);|setSettingsSaveStatus\(result\.saved))/g,'renderProviderKeyStatus(item, "loaded");');
   s=replace(s,'syncReasoning(undefined, changed);','syncReasoning(undefined, changed);\n        if (changed) renderLlmVerification("edited");');
   s=replace(s,'renderSettingsError(result);\n        const docs = {','renderLlmVerification("failed");\n        renderSettingsError(result);\n        const docs = {');
   s=replace(s,'setSettingsSaveStatus(t("llm_models_loaded").replace("{count}", String(models.length)), "success", 4200);','setSettingsSaveStatus("");');
   s=replace(s,'.toolbox-tab:not(.hidden):not(:disabled)', '.toolbox-tab:not(.hidden):not(.off-workspace):not(:disabled)');
 }
 if(!integrated)return s;
 if(file==='launcher/batch.js'){
  const end='    $("startBatch").disabled = state.running || state.items.length === 0;';
  s=replace(s,end,end+'\n    launcherRuntime.reviewBatch?.render(state.items, state.running, renderQueue);');
  const button='    button.textContent = t(labelKey);';
  s=replace(s,button,button+'\n    button.dataset.action = labelKey;');
  const init='    launcherRuntime.onBatchEvent = handleBatchEvent;';
  s=replace(s,init,init+'\n    launcherRuntime.reviewQueueRefresh = renderQueue;');
  s=replace(s,'if (launcherRuntime.validateApiKey?.() === false) return;', 'if (!launcherRuntime.reviewBatch.validate()) return;');
  const submit='    const payload = { items, settings };';
  s=replace(s,submit,'    launcherRuntime.reviewBatch.apply(settings);\n'+submit);
 }
 if(file==='launcher/boot/launcher-workflow-ui.js'){
  const result='    if (lastResult) renderResult();';
  s=replace(s,result,result+'\n    launcherRuntime.reviewTaskPanel?.update(phase,lastResult,artifacts,elapsed);');
  // 关键帧与转写并行，不把它串在最后一个后处理步骤后面。
  s=replace(s,'    if (frames) add("frames", stageLabel(exact ? "frames" : "keyframes"), frameState);',
    '    launcherRuntime.reviewTaskPanel?.renderStages(fragment.children, local, frames && !["waiting","done"].includes(frameState) ? stageLabel(exact ? "frames" : "keyframes") + " · " + stageLabel(frameState) : "");');
  const dispatch='  function onEvent(event) {';
  s=replace(s,dispatch,dispatch+'\n    launcherRuntime.reviewStepProgress?.onEvent(event);');
  // 全局阶段保留「后处理」，具体步骤和批次由卡片与可定位的进度标题显示。
  s=replace(s,'add(key, key === "post" && activeStep ? t("auto_step_" + activeStep) : label(key), state);','add(key, label(key), state);');
  s=replace(s,'readiness = t("running");','readiness = activeStep ? "后处理中…" : t("running");');
  s=replace(s,'      activeStep = event.step;','      if (event.step) activeStep = event.step;');
  s=replace(s,'readiness = t("batch_queue") + " · " + $("batchQueueCount").textContent;',
    'readiness = launcherRuntime.reviewBatch?.readiness() || t("batch_queue");');
  s=replace(s,'else renderMessage($("status"), t(batch ? "mode_batch_hint" : "ready"));','else renderMessage($("status"), t("ready"));');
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
    const missingTiming = isDeepSeekProvider();
    fillSummary(node,missingTiming ? [service[0],{text:"无时间码，无法生成字幕"}] : service);
    if (missingTiming) {
      node.lastElementChild.classList.add("review-limited");
    } else if (distinct) {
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
  // 「在编辑器中校对」显式选择产物，生成本身不替换打开编辑器的默认目标。
  s=replace(s,'      setJsonPath(event.result?.jsonPath || "");\n      $("openMawe").classList.add("attention");','');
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
  s=replace(s,'  if (!panel.open) panel.showModal();',
    '  if (panel.contains($("serverCard"))) { if (!panel.open) panel.showModal(); }\n  else launcherRuntime.reviewProjects.expand();');
 }
 if(file==='launcher/boot/launcher-projects-ui.js'){
  const about=livePart(file,/  const aboutVersion = [\s\S]*?(?=  \$\("aboutSupport"\)\.addEventListener)/);
  s=replace(s,s.match(/^  \$\("aboutAppVersion"\)\.textContent = .+\n/m)[0],about);
  const history='    $("recordRecentProjects").disabled = updating;';
  s=replace(s,history,history+'\n    launcherRuntime.reviewEditor?.syncPreference();');
  s=replace(s,'bridge("choose_file", { kind: "json" })','bridge("choose_file", { kind: "json", previousPath: entry.path })');
  const row='      row.append(icon, meta, time, actions); list.append(row);';
  s=replace(s,row,row+'\n      launcherRuntime.reviewProjects?.decorate(row, entry, update);');
  const status='    $("projectOpenSelected").disabled = state.serverStarting || !$("jsonPath").value.trim();';
  s=replace(s,status,status+'\n    launcherRuntime.reviewProjects?.sync(running);');
  s=replace(s,'$("projectOpenEditor").addEventListener("click", () => { void openServerEditor(); });',
    '$("projectOpenEditor").addEventListener("click", () => { if (state.serverRunning || state.detectedServerUrl) void openEditorInBrowser(state.detectedServerUrl || "http://127.0.0.1:"+currentServerPort()+"/"); else void openServerEditor(); });');
 }
 // 只在离线评审页放行无媒体场景，保留工程本身的错误检查和已有的服务切换确认。
 if(file==='launcher/boot/launcher-settings-startup.js'){
  const navigation=/function selectSettingsTab[\s\S]*?(?=function closeSettings)/;
  const settings=livePart(file,navigation);
  // P1 tracks the active page directly, before separate AI/toolbox navigation.
  s=replace(s,s.match(navigation)[0],replace(settings,'settingsReturnPage = currentNavPage();','settingsReturnPage = activePage;'));
  s=replace(s,`      if (mediaState.status !== "verification_needed" && (!mediaState.hasMedia || !mediaState.mediaExists) && !requestedPayload.mediaPath) {
        expandServer("serverMediaPath");
        return fail("serverMediaPath", errText("server_media_missing", ""));
      }`,'');
  s=replace(s,'      $("serverMediaPath").value = "";','      $("serverMediaPath").value = "";\n      $("serverRememberMedia").checked = false;');
 }
 if(file==='launcher/server/launcher-media-server.js'){
  s=replace(s,'    hint.textContent = t(hint.dataset.i18n);',`    hint.textContent = result.status === "verification_needed" ? t(hint.dataset.i18n)
      : result.hasMedia ? "未找到关联媒体，可直接编辑字幕，也可以选择媒体文件。"
      : "这是纯字幕工程，可直接编辑字幕，也可以选择媒体文件。";`);
 }
 if(file==='shared/tooltip.js'){
  // 进度更新会重建阶段节点，原来的悬停目标可能来不及收到 pointerout。
  const absorb='  function absorbTitleChanges(records) {';
  s=replace(s,absorb,absorb+'\n    const owner = target || pendingTarget;\n    if (owner && (!owner.isConnected || owner.closest(".hidden, [hidden]"))) hideNow();');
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
  const demo='  const postprocessSettings = {};';
  s=replace(s,demo,demo+`
  if (["postprocess","done"].includes(window.reviewOptions.scene)) {
    saved.postprocessApiKeys.deepseek = "maw-review-ai-demo";
    saved.postprocessVerified.deepseek = true;
  }`);
  s=replace(s,'({ ...entry, exists: true })','({ ...entry, exists: entry.exists !== false })');
  const previous='        const previous = payload.previousPath;';
  s=replace(s,previous,previous+'\n        const known = recentHistory.entries.find(entry => entry.path === payload.path);');
  s=replace(s,'recentHistory.entries.unshift({ path: payload.path,','recentHistory.entries.unshift({ ...known, path: payload.path,');
  s=replace(s,'test_and_save_asr_settings: async () => ({ ok: false, errorCode: "probe_demo" }),',local('guide-probe.js'));
  s=replace(s,`test_postprocess_connection: async () => ({
      ok: false, code: "postprocess_connection_failed", connectionHint: "demo",
    }),`,local('ai-probe.js'));
 }
 if(file==='launcher/boot/launcher-onboarding.js') {
  s=local('guide.js');
 }
 if(file==='launcher/i18n/launcher-strings.js'){
  s=replace(s,'请展开识别设置，配置 API Key','请在「转写模型」中配置密钥');
  s=replace(s,'Open recognition settings to configure the API key','Configure the API key in Transcription model');
  s=replace(s,'另有 {count} 个步骤未显示（在工具箱中开启）','另有 {count} 个步骤未显示');
  s=replace(s,'保留每一步的结果文件；失败时总会保留','保留各步结果，失败时始终保留。');
 }
 if(file==='launcher/postprocess.js'){
  const init='  redesignUI = launcherRuntime.createPostprocessUI({';
  s=replace(s,init,local('ai-drawer.js')+'\n'+init);
  s=replace(s,'launcherRuntime.openSettings("llmSettingsSection", focusId);','reviewApi.offer(stepId,focusId);');
  const onVerified='        maybeEnablePendingAutoStep(pendingRequest);';
  s=replace(s,onVerified,onVerified+'\n        reviewApi.verified(pendingRequest);');
  const check='    checkbox.addEventListener("change", () => {\n      autoStepCheckRequests.delete(stepId);';
  s=replace(s,check,check.replace('() =>','event =>'));
  const ready='      if (!checkbox.checked && pendingAutoStep === stepId) cancelPendingAutoStep();';
  s=replace(s,ready,ready+`
      if (event.isTrusted && checkbox.checked && autoStepReady(stepId) && !$("postprocessSheet").classList.contains("open")) {
        openAutoStep(stepId);
      }`);
  // 批量页单独展示摘要，保留完整文案。转写页紧邻标题和开关，只需状态。
  for (const state of ['disabled','empty','steps']) {
    const key='auto_summary_'+state;
    s=replace(s,'t("'+key+'")','t(batchMode ? "'+key+'" : "review_summary_'+state+'")');
  }
  // 输入框下只解释免密钥的情况，AI 处理页只显示配置状态。
  s=replace(s,'t("toolbox_key_loaded").replace("{key}", item.maskedApiKey)','t("redesign_key_ready")');
  s=replace(s,'t("toolbox_key_empty")','t("redesign_key_missing")');
  const keyStatus='$("llmKeyStatus").textContent = keyStatus;';
  s=replace(s,keyStatus,keyStatus+'\n    $("llmKeyStatus").hidden = item.apiKeyRequired !== false || !!item.maskedApiKey;');
 }
 if(file==='launcher/boot/launcher-postprocess-ui.js'){
  // 整合稿与实际抽屉共用步骤的选中和启用状态。
  const sheet=/  function renderSheet\(\) \{[\s\S]*?\n  \}/;
  s=replace(s,s.match(sheet)[0],read('web/'+file).match(sheet)[0]);
  // 导航重绘后，定位到当前步骤。连续使用上一步或下一步时保留按钮焦点。
  s=replace(s,'    $("postprocessSheetClose").focus({ preventScroll: true });',`    const active = $("postprocessSheetSteps").querySelector(".active");
    active.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (![$("postprocessSheetPrev"), $("postprocessSheetNext")].includes(document.activeElement)) {
      active.focus({ preventScroll: true });
    }`);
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
 }
 return s;
}});
const rules=integrated?[workspaceStyles,liveStyles,...['guide','transcribe','recognition','ai-drawer','library','step-progress','task-panel','editor-preview'].map(name=>local(name+'.css'))].join('\n'):p2?local('changes.css')+'\n'+local('p2.css'):'';
const startup=(p2?'window.p2Preview=true;\n':'')+local('storage.js')+'\n'+local('live-bridge.js');
// The sandbox blocks page-load autofocus. expandServer focuses this field on opening the dialog.
let app=original.replace('id="jsonPath" autofocus','id="jsonPath"').replace('<head>','<head><script>'+startup+'</script>').replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,path)=>'<style>'+read(resolve(base,path))+'</style>').replace('</head>',()=>'<style>'+rules+'</style></head>').replace(/<script src="([^"]+)"([^>]*)><\/script>/g,(_,path,attrs)=>'<script'+attrs+'>'+(path.includes('bundle')?code:read(resolve(base,path))).replace(/<\/script/gi,'<\\/script')+'</script>').replaceAll('../../assets/show.webp','data:image/webp;base64,'+readFileSync('assets/show.webp').toString('base64')).replaceAll('../../assets/support-qr.png','data:image/png;base64,'+readFileSync('assets/support-qr.png').toString('base64'));
if(integrated){
 // 仅在整合稿移除这两步的警示标记和悬停提示，保留 LLM 标签。
 for(const step of ['proofread','resegment']){
   app=replace(app,` auto-step-caution" data-auto-step-row="${step}"`,`" data-auto-step-row="${step}"`);
   app=replace(app,` data-i18n-title="auto_step_${step}_title"`,'');
 }
 // Use the same rounded SVG badge for all three headings in this variant.
 const badge=original.match(/<symbol id="keycap-2".*?<\/symbol>/)[0];
 app=app.replace(/<symbol id="keycap-1".*?<\/symbol>/,badge.replace('keycap-2','keycap-1').replace('>2</text>','>1</text>'))
   .replace(/<img class="nav-logo"[^>]*>/,'');
 const icons=['film','folder','chev','preset','key','plus','grip','search','ext','edit'].map(id=>{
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
 .replace('</head>','<style>body{padding:0;display:block}.proto-bar,.titlebar,.note{display:none}.window{width:100%;height:100dvh;border-radius:0;box-shadow:none}#page-transcribe .actionbar>.btn{height:42px;min-width:130px;padding-inline:14px;font-size:14px}</style></head>');
const pages={current:await launcherPage('current'),early,previous:await buildPrevious(historical,local,replace,snapshot),integrated:await launcherPage('integrated'),p2:await launcherPage('p2')};
const revision=execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
const json=JSON.stringify(pages).replaceAll('<','\\u003c');
const shell=local('review.html').replace('/* REVIEW_SCRIPT */',()=>local('review.js'));
const hash=createHash('sha256').update(json).update(shell).digest('hex').slice(0,9);
const ui=shell.replace('REVIEW_PAGES',()=>json).replace('REVISION',revision+' · '+hash);
write('launcher-review.html',ui);
write('launcher-p2.html','<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=launcher-review.html#ai5"><a href="launcher-review.html#ai5">P2 · AI 校对</a>');
write('launcher-welcome.html','<!doctype html><meta charset="utf-8"><title>MAW · 新手引导</title><meta http-equiv="refresh" content="0;url=launcher-review.html#onboarding"><a href="launcher-review.html#onboarding">打开新手引导</a>\n'.trimEnd());
write('launcher-ocr.html',local('ocr.html.in'));
console.log(out+'launcher-review.html',revision,hash)
