import {buildLauncher} from '../../../../scripts/build-launcher.mjs';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

export async function buildPrevious(read, local, replace) {
  const {code}=await buildLauncher(undefined,{transform(path,src){
   if(path.endsWith('launcher-settings-startup.js'))return src.replace('await waitForBackend()','null');
   if(path.endsWith('launcher-postprocess-ui.js'))return src.replace('const visibleSteps =', 'window.setPreviewPins = ids => { pins = new Set(ids); hasPreference=true; }; const visibleSteps =');
   if(path.endsWith('launcher-mock-api.js'))return src
   .replace('let saved = { apiKey: ""','let saved = { apiKey: "demo-only"')
   .replace('guiLang: ""','guiLang: "zh"').replace('theme: null','theme: "dark"').replace('deepseek-flash','deepseek-v4-flash')
   .replace('version: 1, enabled: false, retainIntermediate','version: 1, enabled: true, retainIntermediate')
   .replace('path: kind === "json"', 'path: kind === "media" ? "D:/视频/工作室日记/04/工作室日记 · 第四期.mp4" : kind === "json"')
   .replace(/start_transcription: async [\s\S]*?(?=\n    cancel_transcription:)/, 'start_transcription: async () => { window.simulateJob(launcherRuntime); return { ok:true }; },')
   .replace('cancel_transcription: async () => {','cancel_transcription: async () => { clearTimeout(window.demoTimer);');
   if(path.endsWith('/postprocess.js'))return src.replace('function initializeAutoPostprocess() {',local('preview-plan.js')+'\nfunction initializeAutoPostprocess() {');
   return src;
  }});
  for(const key of ['setPreviewPins','simulateJob','syncPreviewPlan'])if(!code.includes(key))throw Error('missing '+key);
  const inline=js=>'<script>'+js.replace(/<\/script/gi,'<\\/script')+'</script>';
  let page=read('web/launcher/index.html')
   .replace(/<button id="navToolbox".*?<\/button>/, '$&<button id="navAI" class="nav-item" type="button"><svg class="i" aria-hidden="true"><use href="#i-spark"></use></svg><span>AI 处理</span></button>')
   .replace('<head>',()=>'<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; media-src blob: data:; connect-src \'none\'">')
   .replace(/<script src="\.\.\/shared\/new-feats\/startup.js".*<\/script>/,()=>inline(local('preview-start.js'))+'<script data-surface="launcher">'+read('web/shared/new-feats/startup.js')+'</script>')
   .replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,p)=>'<style>'+read('web/launcher/'+p)+'</style>')
   .replace(/\.\.\/\.\.\/assets\/(show.webp|support-qr.png)/g,(_,p)=>'data:image/'+p.split('.')[1]+';base64,'+readFileSync('assets/'+p).toString('base64'))
   .replace(/src="(artwork\/[\w-]+\.webp)"/g, (_,path) => 'src="data:image/webp;base64,'+readFileSync('web/launcher/'+path).toString('base64')+'"')
   .replace('<script src="boot/launcher-bundle.js"></script>',()=>inline(code)+inline(local('preview-events.js')));
  const cases = execFileSync(process.argv[2] || 'python', ['docs/plans/launcher-redesign/comparison/ai-cases.py'], {encoding:'utf8'});
  const tooltip = read('web/shared/tooltip.js').replace('export function initMaweTooltip(', 'function initMaweTooltip(');
  let html = replace(local('previous.html.in'), '__AI_DATA__', cases.trim());
  html = replace(html, '__TOOLTIP__', tooltip);
  html = replace(html, '__LOGO__', 'data:image/webp;base64,' + readFileSync('assets/show.webp').toString('base64'));
  html = replace(html, '__LAUNCHER__', JSON.stringify(page).replaceAll('<','\\u003c'));
  return replace(html, '\ndemoStart()\n</script>', '\ndemoStart()\n'+local('previous-bridge.js')+'\n</script>');
}
