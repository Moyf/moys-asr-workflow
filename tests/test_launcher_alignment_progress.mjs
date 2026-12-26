import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function fixture() {
  const controls = new Map(), timers = new Map(); let next = 0;
  const $ = id => {
    if (!controls.has(id)) controls.set(id, {
      textContent: '', style: {}, attributes: {},
      classList: {values: new Set(), add(x) {this.values.add(x);}, remove(x) {this.values.delete(x);}, toggle(x,on) {on ? this.add(x) : this.remove(x);}},
      setAttribute(k,v) {this.attributes[k]=v;}, removeAttribute(k) {delete this.attributes[k];},
    });
    return controls.get(id);
  };
  const state = {config: {}, alignmentModelManagementId: 'qwen3-forced-aligner-0.6b', alignmentPreparing: '', alignmentProgressMessage: ''};
  const context = vm.createContext({state, $, t: x => x, Date,
    setTimeout: f => {timers.set(++next,f);return next;}, clearTimeout: id => timers.delete(id),
    setInterval: () => 1234, clearInterval: () => {},
  });
  vm.runInContext(readFileSync(new URL('../web/launcher/local/launcher-local-models.js', import.meta.url), 'utf8'),context);
  const run = text => vm.runInContext(text,context);
  return {state,$,run,timers,context};
}

test('alignment wait starts at click, cache heartbeats do not hide it, phase change restarts wait', () => {
  const {run,timers,$}=fixture();
  run('startDownload("alignment")');
  assert.equal(timers.size,1);
  [...timers.values()][0]();
  assert.equal($('prepareAlignmentModelWait').textContent,'alignment_waiting');
  run('observeDownload("alignment", {kind:"cache",cacheBytes:123})');
  assert.equal($('prepareAlignmentModelWait').classList.values.has('hidden'),false);
  run('observeDownload("alignment", {kind:"phase",phase:"extract"})');
  assert.equal($('prepareAlignmentModelWait').classList.values.has('hidden'),true);
  assert.equal(timers.size,1);
  run('finishDownload("alignment")');
  assert.equal(timers.size,0);
});

test('only trustworthy byte totals produce a percentage; file counts stay indeterminate', () => {
  const {run,state,$}=fixture(); state.alignmentPreparing='qwen';
  state.alignmentProgress={kind:'transfer',currentBytes:50,totalBytes:100};
  run('renderAlignmentModelProgress()');
  assert.equal($('alignmentModelProgressTrack').attributes['aria-valuenow'],'50');
  for (const progress of [{kind:'files',filesReady:1,totalFiles:2},{kind:'transfer',currentBytes:500},{kind:'transfer',currentBytes:101,totalBytes:100}]) {
    state.alignmentProgress=progress;run('renderAlignmentModelProgress()');
    assert.equal($('alignmentModelProgressTrack').attributes['aria-valuenow'],undefined);
    assert.equal($('alignmentModelProgressBar').style.width,'');
  }
});

test('source and real stage remain visible and cancellation does not restart wait', () => {
  const {run,timers}=fixture();
  assert.equal(run('formatModelProgress({kind:"phase",phase:"connect",source:"Hugging Face"})'),'download_phase_connect · Hugging Face');
  run('startDownload("alignment");downloadTasks.alignment.cancelling=true;clearDownloadWait("alignment");observeDownload("alignment",{kind:"files",filesReady:2})');
  assert.equal(timers.size,0);
});

test('late cancellation receipt cannot restart a completed alignment wait', async () => {
  const {run,state,timers,context}=fixture();
  let reply;
  context.bridge=()=>new Promise(resolve=>{reply=resolve;});
  run('startDownload("alignment")');
  state.alignmentPreparing=state.alignmentModelManagementId;
  const stopping=run('stopDownload("alignment","cancel_alignment_model",()=>{})');
  run('finishDownload("alignment",true)');
  state.alignmentPreparing='';
  reply({ok:true,cancelling:false});
  await stopping;
  assert.equal(timers.size,0);
});

test('late cancellation receipt cannot affect a new alignment of the same model', async () => {
  const {run,state,timers,context}=fixture();
  const replies=[];
  context.bridge=()=>new Promise(resolve=>{replies.push(resolve);});
  run('startDownload("alignment")');
  state.alignmentPreparing=state.alignmentModelManagementId;
  const first=run('stopDownload("alignment","cancel_alignment_model",()=>{})');
  run('finishDownload("alignment",true);startDownload("alignment")');
  const second=run('stopDownload("alignment","cancel_alignment_model",()=>{})');
  replies[0]({ok:true,cancelling:false});
  await first;
  assert.equal(run('downloadTasks.alignment.cancelling'),true);
  assert.equal(timers.size,0);
  replies[1]({ok:true,cancelling:false});
  await second;
  assert.equal(run('downloadTasks.alignment.cancelling'),false);
  assert.equal(timers.size,1);
});

function pathFixture() {
  const paths = {qwen: '/models/original'};
  const calls = [];
  const state = {alignmentModelPaths:paths,alignmentPreparing:''};
  const context=vm.createContext({state,savePrefsNow:async p=>{calls.push(p);return {ok:true};},refreshAlignmentModels:async()=>calls.push('scan'),renderLocalAlignmentModel:()=>{},applyErrorResult:()=>{}});
  const source=readFileSync(new URL('../web/launcher/boot/launcher-notify-backend.js',import.meta.url),'utf8');
  const start=source.indexOf('async function saveAlignmentModelPath(');
  const end=source.indexOf('$("pickAlignmentModelPath")',start);
  vm.runInContext(source.slice(start,end),context);
  return {context,state,calls};
}

test('manual path save and clear are per-model and scan after persistence', async()=>{
  const {context,state,calls}=pathFixture();
  await vm.runInContext('saveAlignmentModelPath("qwen", "/models/new")',context);
  assert.equal(calls[0].alignmentModelPaths.qwen,'/models/new'); assert.equal(calls[1],'scan');
  await vm.runInContext('saveAlignmentModelPath("qwen", "")',context);
  assert.equal(state.alignmentModelPaths.qwen,''); assert.equal(calls[2].alignmentModelPaths.qwen,'');
});

test('failed manual directory save restores old mapping without overwriting a newer edit', async()=>{
  const {context,state}=pathFixture();
  context.savePrefsNow=async()=>({ok:false});
  await vm.runInContext('saveAlignmentModelPath("qwen", "/bad")',context);
  assert.equal(state.alignmentModelPaths.qwen,'/models/original');
  context.savePrefsNow=async()=>{state.alignmentModelPaths.qwen='/newer';return {ok:false};};
  await vm.runInContext('saveAlignmentModelPath("qwen", "/bad")',context);
  assert.equal(state.alignmentModelPaths.qwen,'/newer');
});
