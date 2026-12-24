import {buildPrevious} from './previous.mjs';
import {buildLauncher} from '../../../../scripts/build-launcher.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const dir='docs/plans/launcher-redesign/comparison/', base='web/launcher/', read=p=>readFileSync(p,'utf8'), local=p=>read(dir+p).replaceAll('\r\n','\n');
const out='.artifacts/launcher-comparison/';
mkdirSync(out,{recursive:true});
const write=(file,t)=>writeFileSync(out+file,t.replaceAll('\r\n','\n'));
const replace=(s,key,x)=>{if(s.split(key).length!==2)throw Error(key);return s.replace(key,()=>x)};
const original=read(base+'index.html'), css=read(base+'launcher.css');
const {code}=await buildLauncher(process.cwd(),{transform(file,s){
 if(file==='launcher/boot/launcher-mock-api.js'){
  s=replace(s,'test_and_save_asr_settings: async () => ({ ok: false, errorCode: "probe_demo" }),',local('guide-probe.js'));
 }
 if(file==='launcher/boot/launcher-onboarding.js') {
  s=local('guide.js');
 }
 if(file==='launcher/i18n/launcher-strings.js'){
  const words=JSON.parse(local('labels.json'));
  for(const [i,label] of ['查看内置提示词','View built-in prompt'].entries()){
   const marker='redesign_builtin_prompt: "' +label+ '",';
   s=replace(s,marker,marker+'\n  '+Object.entries(words).map(([k,v])=>k+': '+JSON.stringify(v[i])+',').join('\n  '));
  }
 }
 if(file==='launcher/postprocess.js'){
  s=replace(s,'.toolbox-tab:not(.hidden):not(:disabled)', '.toolbox-tab:not(.hidden):not(.off-workspace):not(:disabled)');
 }
 if(file==='launcher/boot/launcher-postprocess-ui.js'){
  s=replace(s,'  function refresh() {',local('controls.js')+'\n'+local('workspace.js')+'\n  function refresh() {');
  s=replace(s,'targetField.querySelector("label").textContent = tr("auto_translate_target");','targetField.querySelector("label").textContent = tr("auto_translate_target");\n    renderWorkspace();');
 }
 return s;
}});
const revision=execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim();
const styles=css.slice(css.indexOf('.tune .choices {'),css.indexOf('}',css.indexOf('.tune .choices button[aria-pressed=true]'))+1).replaceAll('.tune .choices','.revised #pageToolbox .choices').replace('var(--accent-soft)','var(--accent-tint)');
const rules=styles+'\n'+local('changes.css')+'\n'+local('guide.css');
const startup=local('storage.js')+'\n'+local('live-bridge.js');
// The sandbox blocks page-load autofocus. expandServer focuses this field on opening the dialog.
let app=original.replace('id="jsonPath" autofocus','id="jsonPath"').replace('<head>','<head><script>'+startup+'</script>').replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,path)=>'<style>'+read(resolve(base,path))+'</style>').replace('</head>',()=>'<style>'+rules+'</style></head>').replace(/<script src="([^"]+)"([^>]*)><\/script>/g,(_,path,attrs)=>'<script'+attrs+'>'+(path.includes('bundle')?code:read(resolve(base,path))).replace(/<\/script/gi,'<\\/script')+'</script>').replaceAll('../../assets/show.webp','data:image/webp;base64,'+readFileSync('assets/show.webp').toString('base64')).replaceAll('../../assets/support-qr.png','data:image/png;base64,'+readFileSync('assets/support-qr.png').toString('base64'));
app=app.replace(/src="(artwork\/[\w-]+\.(png|webp))"/g,(_,path,type)=>
 'src="data:image/'+type+';base64,'+readFileSync(resolve(base,path)).toString('base64')+'"');
const previous=await buildPrevious(read,local,replace);
const hash=createHash('sha256').update(app).update(previous).update(local('review.html')).digest('hex').slice(0,9);
let ui=local('review.html').replace('PREVIOUS_HTML',()=>JSON.stringify(previous).replaceAll('<','\\u003c')).replace('REVISION',revision+' · '+hash).replace('APP_HTML',()=>JSON.stringify(app).replaceAll('<','\\u003c'));
write('launcher-review.html',ui);
write('launcher-welcome.html','<!doctype html><meta charset="utf-8"><title>MAW · 新手引导</title><meta http-equiv="refresh" content="0;url=launcher-review.html#onboarding"><a href="launcher-review.html#onboarding">打开新手引导</a>\n'.trimEnd());
write('launcher-ocr.html',local('ocr.html.in'));
console.log(out+'launcher-review.html',revision,hash)
