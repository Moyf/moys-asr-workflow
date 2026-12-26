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
