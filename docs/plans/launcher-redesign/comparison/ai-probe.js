test_postprocess_connection: async payload => {
  const {providerId,baseUrl,model}=payload;
  const key=payload.apiKey || saved.postprocessApiKeys[providerId];
  const drawer=document.getElementById("reviewApiSheet");
  if(!drawer?.open)return {ok:false,code:"postprocess_connection_failed",connectionHint:"demo"};
  if(!baseUrl)return {ok:false,field:"postprocessBaseUrl",detail:"请填写 API URL。"};
  if(!model)return {ok:false,field:"postprocessModel",detail:"请填写模型名。"};
  if(apiKeyRequired(providerId,baseUrl) && key!=="maw-review-ai-demo")
    return {ok:false,field:"postprocessApiKey",detail:"请先填入示例密钥，再测试并保存。"};
  // 离线验证只认可演示密钥或无需密钥的本地服务，绝不发起请求。
  let closed=false;
  const cancel=()=>{closed=true;};
  drawer.addEventListener("beforetoggle",cancel,{once:true});
  await new Promise(resolve=>setTimeout(resolve,420));
  drawer.removeEventListener("beforetoggle",cancel);
  if(closed || !drawer.open || document.getElementById("llmProvider").value!==providerId)
    return {ok:false,detail:"已取消验证。"};
  const guide=document.getElementById("pageOnboarding");
  if(guide.hasAttribute("data-reject-once")){
    guide.removeAttribute("data-reject-once");
    parent.postMessage("guide-rejected","*");
    return {ok:false,detail:"模拟验证失败，请检查配置后重试。"};
  }
  const result=savePostprocessSettings(payload);
  saved.postprocessVerified[providerId]=true;
  return {...result,verified:true,saved:true};
},
