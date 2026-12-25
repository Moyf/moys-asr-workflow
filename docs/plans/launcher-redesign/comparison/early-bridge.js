(() => {
  const {scene,theme}=window.reviewOptions;
  function applyTheme(value) {
    if(document.documentElement.dataset.theme!==value)document.querySelector("#themeBtn").click();
  }
  applyTheme(theme);
  window.addEventListener("message",event=>{
    if(event.source===parent && event.data?.theme)applyTheme(event.data.theme);
  });
  const pages={queue:"batch",llm:"settings",runtime:"settings",ai5:"toolbox",ocr:"toolbox",burn:"toolbox"};
  const page=pages[scene]||scene;
  document.querySelector('.nav-item[data-page="'+page+'"]')?.click();
  document.querySelector('.proto-bar [data-state="'+scene+'"]')?.click();
  if(scene==="sheet")document.querySelector("#demoDrawer").click();
  if(["runtime","llm"].includes(scene))document.querySelector('[data-set="'+scene+'"]').click();
  const tool={ai5:"proofread",ocr:"ocr",burn:"burn"}[scene];
  if(tool)document.querySelector('[data-tool="'+tool+'"]').click();
  document.addEventListener("click",event=>{
    const page=document.querySelector(".page.on")?.id.replace("page-","");
    let next=page;
    if(page==="transcribe")next=document.querySelector("#sheet.on")?"sheet":document.querySelector(".proto-bar [data-state].on")?.dataset.state;
    if(page==="toolbox")next={proofread:"ai5",ocr:"ocr",burn:"burn"}[document.querySelector("#tbNav .on")?.dataset.tool];
    if(page==="settings")next=({llm:"llm",runtime:"runtime"})[document.querySelector("#setNav .on")?.dataset.set]||"settings";
    if(event.isTrusted && next) parent.postMessage({observedScene:next},"*");
  });
})();
