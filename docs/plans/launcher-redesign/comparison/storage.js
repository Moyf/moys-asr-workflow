(() => {
  const options=window.reviewOptions;
  for (const name of ["localStorage","sessionStorage"]) {
    const values=new Map([["MAW_GUI_THEME",options.theme],["maw.new-features.launcher.v1",'{"enabled":false,"seen":[],"recent":""}']]);
    if(name==="localStorage" && (options.version==="integrated" || ["projects","workbench"].includes(options.scene))) {
      const list=[
        ["D:\\Videos\\访谈\\访谈-第三期.mosp","film",412],["D:\\Videos\\访谈\\访谈-第二期.mosp","film"],
        ["E:\\Podcast\\播客-番外.mosp","music"],["D:\\课程\\课程-第 5 讲.mosp","doc"],
        ["D:\\字幕\\纯字幕示例.mosp","doc",86],["E:\\Podcast\\播客-第 12 期.mosp","music"],
        ["D:\\课程\\课程-第 4 讲.mosp","film"],["D:\\课程\\课程-第 3 讲.mosp","film"],
        ["E:\\Podcast\\播客-第 11 期.mosp","music"],["D:\\课程\\课程-第 2 讲.mosp","film"],
        ["D:\\课程\\课程-第 1 讲.mosp","film"],["E:\\Podcast\\播客-第 10 期.mosp","music"]
      ];
      const entries=list.map(([path,kind,segments],i)=>({
        path,kind,segments,exists:i!==3,openedAt:new Date(Date.now()-i*86400000).toISOString()
      }));
      values.set("maw.launcher.mock.recent_projects",JSON.stringify({enabled:true,entries,lastEditedPath:entries[0].path,reopenLast:options.reopenLast}));
      values.set("maw.review.lastEdited",entries[0].path);
    }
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
