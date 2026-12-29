const routes={
 combo:'toolboxComboTab',
 match:'toolboxMatchTab',replace:'toolboxReplaceTab',ocr:'toolboxOcrTab',timestamps:'toolboxTimestampsTab',
 ai4:'toolboxCleanupTab',ai5:'toolboxProofreadTab',ai6:'toolboxResegmentTab',ai7:'toolboxLlmTab',ai8:'toolboxCustomTab',
 script:'toolboxScriptAlignmentTab',burn:'toolboxBurnSubtitleTab',takes:'toolboxAlignmentTab',audio:'toolboxExtractAudioTab',wave:'toolboxWaveformTab'
};
function reviewRoute(){
 const page=document.querySelector('.page[data-page]:not(.hidden)')?.dataset.page;
 if(page!=='toolbox')return page||'';
 const tab=document.querySelector('#toolboxToolNav .toolbox-tab.active')?.id;
 return Object.keys(routes).find(k=>routes[k]===tab)||'';
}
window.addEventListener('message',e=>{
 if(e.source!==parent)return;
 if(e.data?.readRoute)parent.postMessage({from:'live',route:reviewRoute()},'*');
 const route=e.data?.navigate;
 if(!route||route===reviewRoute()||document.querySelector('dialog[open],#postprocessScrim.open'))return;
 if(['projects','batch','transcribe'].includes(route)){
   document.querySelector('[data-nav-page="'+route+'"]')?.click();
 }else if(Object.hasOwn(routes,route)){
   if(document.getElementById('pageToolbox').classList.contains('hidden'))document.getElementById('navToolbox').click();
   document.getElementById(routes[route])?.click();
 }
});

// Both review variants are offline. Keep manual checks inside the preview.
document.addEventListener('click',event=>{
  const button=event.target.closest?.('#launcherCheckUpdates,#aboutCheckUpdates');
  if(!button)return;
  event.stopImmediatePropagation();
  const label={
    en:'The offline preview does not check for updates.',
    ja:'オフラインプレビューでは更新を確認できません。',
    'zh-TW':'離線預覽不會檢查更新。'
  }[document.documentElement.lang]||'离线预览不会检查更新。';
  document.getElementById(button.id==='launcherCheckUpdates'?'launcherUpdateStatus':'aboutUpdateStatus').textContent=label;
},true);
