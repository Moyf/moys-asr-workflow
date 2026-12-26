  // Only navigation and step visibility cross the sandbox boundary, never files or credentials.
  const destinations=window.p2Preview
    ? {navTranscribe:"empty",navBatch:"batch",navProjects:"projects",navWorkbench:"workbench"}
    : {navAI:"ai5",navToolbox:"match",script:"script",retakes:"takes"};
  document.addEventListener("click",event=>{
    const link=event.target.closest?.("#appNav .nav-item, #pageWorkbench [data-intent]");
    const target=link?.dataset.intent || link?.id;
    if(!event.isTrusted || !target || !Object.hasOwn(destinations,target))return;
    event.stopImmediatePropagation();
    parent.postMessage({reviewNav:target,scene:destinations[target],visibleSteps:visibleSteps()},"*");
  },true);
  window.addEventListener("message",event=>{
    if(event.source!==parent || !Array.isArray(event.data?.visibleSteps))return;
    pins=new Set(steps.filter(id=>event.data.visibleSteps.includes(id)));
    for(const id of steps)if(!pins.has(id))$(checkboxes[id]).checked=false;
    savePins();
    render();
    const target=event.data.reviewNav;
    if(window.p2Preview && ["script","retakes"].includes(target)){
      launcherRuntime.openWorkbenchTool(target);
      parent.postMessage({observedScene:reviewRoute()},"*");
      return;
    }
    if(["navToolbox","navAI","navTranscribe","navBatch","navProjects","navWorkbench"].includes(target)){
      $(target).click();
      $(target).focus({preventScroll:true});
    }
  });
