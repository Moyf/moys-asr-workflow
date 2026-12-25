  // Only step visibility crosses the sandbox boundary, never file paths or credentials.
  const destinations=window.p2Preview
    ? {navTranscribe:"empty",navBatch:"batch",navProjects:"projects",navWorkbench:"workbench"}
    : {navAI:"ai5",navToolbox:"match"};
  document.addEventListener("click",event=>{
    const link=event.target.closest?.("#appNav .nav-item");
    if(!event.isTrusted || !link || !Object.hasOwn(destinations,link.id))return;
    event.stopImmediatePropagation();
    parent.postMessage({reviewNav:link.id,scene:destinations[link.id],visibleSteps:visibleSteps()},"*");
  },true);
  window.addEventListener("message",event=>{
    if(event.source!==parent || !Array.isArray(event.data?.visibleSteps))return;
    pins=new Set(steps.filter(id=>event.data.visibleSteps.includes(id)));
    for(const id of steps)if(!pins.has(id))$(checkboxes[id]).checked=false;
    savePins();
    render();
    const target=event.data.reviewNav;
    if(["navToolbox","navAI","navTranscribe","navBatch","navProjects","navWorkbench"].includes(target)){
      $(target).click();
      $(target).focus({preventScroll:true});
    }
  });
