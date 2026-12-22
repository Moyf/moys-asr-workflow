(()=>{
 const stash=new Map([['MAW_GUI_THEME','dark'],['maw.new-features.launcher.v1',JSON.stringify({enabled:false,seen:[],recent:''})]]);
 Object.defineProperty(window,'localStorage',{value:{getItem:k=>stash.get(k)??null,setItem:(k,v)=>stash.set(k,String(v)),removeItem:k=>stash.delete(k),clear:()=>stash.clear(),key:i=>Array.from(stash.keys())[i],get length(){return stash.size}}});
})();
window.simulateJob=rt=>{
 window.demoTimer=setTimeout(()=>{
  const base='D:/视频/工作室日记/04/工作室日记 · 第四期.qwen-audio';
  rt.onBackendEvent({type:'done',result:{jsonPath:base+'.mosp',srtPath:base+'.srt'}});
  parent.postMessage({studio:'done'},'*');
 },window.fastPreview?80:1400);
};
