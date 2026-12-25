;(()=>{
 const page=()=>!document.querySelector('#launcher-demo')?.hidden&&document.querySelector('#launcher-demo')?(previewBatch?'batch':'transcribe'):document.querySelector('#list')?'projects':document.querySelector('.ai')?'ai'+aiTask:tools[active]?.[4]||'';
 function navigate(route){
   if(route===page())return;
   if(route==='projects')go(3);
   else if(route==='transcribe'||route==='batch')go(route==='batch'?1:0);
   else if(/^ai[4-8]$/.test(route))pickAI('b'+route.slice(2));
   else {const i=tools.findIndex(t=>t[4]===route);if(i>=0)openTool(i)}
 }
 window.addEventListener('message',e=>{
   if(e.source!==parent)return;
   if(e.data?.readRoute)parent.postMessage({from:'prev',route:page()},'*');
   if(e.data?.navigate)navigate(e.data.navigate);
 });
 const initialRoute=/*INITIAL_ROUTE*/;
 if(initialRoute==="done")stage(2);
 else if(initialRoute==="ready"){
   go(0);
   function selectMedia(event){
     if(event.source!==frame?.contentWindow || event.data?.studio!=="ready")return;
     frame.contentWindow.postMessage({selectReviewMedia:true},"*");
     window.removeEventListener("message",selectMedia);
   }
   window.addEventListener("message",selectMedia);
 }else navigate(initialRoute);
 document.addEventListener('click',()=>requestAnimationFrame(()=>{
   const route=page();
   parent.postMessage({observedScene:route==='transcribe'?'empty':route},'*');
 }));
})();
