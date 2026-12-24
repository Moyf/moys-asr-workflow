(()=>{
 const stash=new Map([['MAW_GUI_THEME','dark'],['maw.new-features.launcher.v1',JSON.stringify({enabled:false,seen:[],recent:''})]]);
 for(const k of ['localStorage','sessionStorage'])Object.defineProperty(window,k,{value:{getItem:k=>stash.get(k)??null,setItem:(k,v)=>stash.set(k,String(v)),removeItem:k=>stash.delete(k),clear:()=>stash.clear(),key:i=>Array.from(stash.keys())[i],get length(){return stash.size}}});
 Object.defineProperty(navigator,'language',{value:'zh-CN'});
 document.documentElement.classList.add('revised');
 window.addEventListener('message',e=>{
  if(e.source!==parent||typeof e.data?.revised!=='boolean')return;
  document.documentElement.classList.toggle('revised',e.data.revised);
  window.dispatchEvent(new Event('reviewchange'));
 });
 window.addEventListener('mawlauncherready',()=>setTimeout(()=>{
  if(!document.documentElement.hasAttribute('data-welcome')){
    document.getElementById('navToolbox').click();
    document.getElementById('toolboxProofreadTab').click();
  }
  parent.postMessage('ready','*');
 },50));
})();
