(()=>{
 const by=id=>document.getElementById(id);
 const collect=map=>Object.fromEntries(Object.entries(map).map(([id,field])=>[id,by(id)[field]]));
 let keys={};
 window.addEventListener('message',e=>{
  if(e.source===parent && e.data?.selectReviewMedia) by('dropZone').click();
  if(e.source!==parent||e.data?.studio!=='show')return;
  const {plan,replay,batch}=e.data;
  keys=plan.keys;
  if(by('pageTranscribe').classList.contains('hidden')||batch)by(batch?'navBatch':'navTranscribe').click();
  window.syncPreviewPlan(plan);
  if(replay){
   window.fastPreview=true;
   by('dropZone').click();
   setTimeout(()=>by('start').click(),100);
  }
 });
 function leave(studio){
  parent.postMessage({studio,plan:{...window.readPreviewPlan(),fields:collect(keys)}},'*')
 }
 const routes={navAI:'ai',navToolbox:'tools',navProjects:'projects',autoPostprocessManage:'manage',postprocessSheetToolbox:'sheet',reviewTranscription:'review',previewProjects:'projects',previewTools:'use',previewRestart:'restart'};
 document.addEventListener('click',e=>{
  const id=e.target.closest('button')?.id;
  if(!Object.hasOwn(routes,id))return;
  e.preventDefault();e.stopImmediatePropagation();
  if(id==='postprocessSheetToolbox')by('postprocessSheetClose').click();
  leave(routes[id])
 },true);
 for(const [id,label] of [['previewTools','在工具箱中处理'],['previewProjects','查看最近工程'],['previewRestart','重播演示']]){
  const b=document.createElement('button');b.id=id;b.type='button';b.className='ghost small';b.textContent=label;b.style.margin='8px 0 0 10px';by('transcriptionResult').append(b);
 }
 for(const id of ['apiKey','llmApiKey'])if(by(id)){by(id).readOnly=true;by(id).title='离线演示，无需输入密钥'}
 const ready=()=>{
  if(!document.body.classList.contains('launcher-ready')||!window.syncPreviewPlan||!window.setPreviewPins)return setTimeout(ready,20);
  parent.postMessage({studio:'ready'},'*');
 };
 setTimeout(ready,10);
})();
