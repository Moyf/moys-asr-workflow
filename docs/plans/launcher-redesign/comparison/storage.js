(() => {
  const options=window.reviewOptions;
  for (const name of ["localStorage","sessionStorage"]) {
    const values=new Map([["MAW_GUI_THEME",options.theme],["maw.new-features.launcher.v1",'{"enabled":false,"seen":[],"recent":""}']]);
    Object.defineProperty(window,name,{value:{
      getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),
      removeItem:key=>values.delete(key),clear:()=>values.clear(),key:index=>[...values.keys()][index],
      get length(){return values.size}
    }});
  }
  Object.defineProperty(navigator,"language",{value:"zh-CN"});
  document.documentElement.classList.toggle("revised",options.version==="integrated");
  window.addEventListener("load",()=>window.dispatchEvent(new Event("pywebviewready")));
})();
