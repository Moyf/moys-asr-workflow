test_and_save_asr_settings: async payload => {
  // No network, file access, project data or real credentials in the review.
  if ($("reviewModelSheet")?.open && payload?.apiKey===reviewDemoKey) {
    await new Promise(resolve=>setTimeout(resolve,450));
    return {ok:true,maskedApiKey:"••••demo"};
  }
  if (payload?.apiKey !== "maw-guide-sample" || $("pageOnboarding").classList.contains("hidden"))
    return {ok:false,errorCode:"probe_demo"};
  if(payload.providerId==="doubao"&&!payload.allowSampleRequest)return {ok:false,errorCode:"probe_consent"};
  await new Promise(resolve=>setTimeout(resolve,500));
  if($("pageOnboarding").hasAttribute("data-reject-once")){
    $("pageOnboarding").removeAttribute("data-reject-once");
    parent.postMessage("guide-rejected","*");
    return {ok:false,errorCode:"probe_auth"};
  }
  return {ok:true,maskedApiKey:"••••demo"};
},
