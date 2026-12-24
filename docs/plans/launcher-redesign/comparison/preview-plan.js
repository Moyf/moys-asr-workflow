window.syncPreviewPlan=({ids,enabled,values,indices,checks,master})=>{
 window.setPreviewPins(ids);
 for(const id of AUTO_STEP_ORDER)$(AUTO_STEP_CHECKBOXES[id]).checked=ids.includes(id)&&enabled.includes(id);
 if(enabled.length&&master)$('autoPostprocessEnabled').checked=true;
 for(const [key,value] of Object.entries(values))$(key).value=value;
 for(const [key,index] of Object.entries(indices))$(key).selectedIndex=index;
 for(const [key,checked] of Object.entries(checks))$(key).checked=checked;
 syncTranslationControls('auto',{persist:false});
 renderOcrRegion();syncReplacementSeparator();renderReplacementPreview();
 renderAutoPostprocessState();
};
window.readPreviewPlan=()=>({
 enabled:AUTO_STEP_ORDER.filter(id=>$(AUTO_STEP_CHECKBOXES[id]).checked),
 master:$('autoPostprocessEnabled').checked
});
