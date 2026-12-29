// Run after build.mjs. Exercise the same sandboxed, offline HTML the reviewer opens.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';

const dir = '.artifacts/launcher-comparison/';
const url = pathToFileURL(dir + 'launcher-review.html').href;
mkdirSync(dir + 'checks', {recursive:true});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1130,height:960}});
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('Unexpected network request');
  });
  const frame = page.frameLocator('iframe:visible');
  const $ = selector => frame.locator(selector);
  const tab = name => $('#toolbox' + name + 'Tab');
  const screenshot = name => page.screenshot({path:dir+'checks/'+name+'.png'});
  const open = async scene => {
    await page.goto(url + '#' + scene);
    await $('#toolboxPanel').waitFor();
    await $('#toolboxInputName').waitFor({state:'attached'});
  };
  const checkChoiceLayout = async (panel, count, key) => {
    const groups = $('#'+panel+' .choices:visible');
    assert.equal(await groups.count(),count,key);
    for (const group of await groups.all()) {
      const layout = await group.evaluate(node=>{
        const label = document.getElementById(node.getAttribute('aria-labelledby')).getBoundingClientRect();
        const box = node.getBoundingClientRect(), field = node.parentElement, style = getComputedStyle(field);
        return {
          gap:box.left-label.right,
          center:(box.top+box.bottom-label.top-label.bottom)/2,
          right:field.getBoundingClientRect().right-parseFloat(style.paddingRight)-parseFloat(style.borderRightWidth)-box.right,
          overflow:field.scrollWidth-field.clientWidth
        };
      });
      assert.ok(layout.gap>=8 && Math.abs(layout.center)<1 && Math.abs(layout.right)<1 && layout.overflow<=1,
        key+' '+JSON.stringify(layout));
    }
  };
  // Check the actual button and track dimensions on both themes.
  const choiceStyle = async node => {
    await Promise.all(node.getAnimations({subtree:true}).map(animation=>animation.finished));
    const group = getComputedStyle(node);
    const selected = getComputedStyle(node.querySelector('button.on,button[aria-pressed=true]'));
    return {
      geometry:[group.height, group.padding, group.gap, group.borderRadius,
        selected.height, selected.borderRadius, selected.padding, selected.lineHeight],
      colors:[group.backgroundColor, selected.backgroundColor],
    };
  };
  const verifyChoices = async selector => {
    const group = $(selector);
    await group.waitFor();
    const buttons = group.locator('button');
    assert.equal(await buttons.count(), 2, selector);
    for (const i of [1,0]) {
      await buttons.nth(i).click();
      const light = await group.evaluate(choiceStyle);
      assert.deepEqual(light.colors,['rgb(227, 227, 231)','rgb(255, 255, 255)'],selector);
      await page.selectOption('#theme','dark');
      await $('html:not([data-theme="light"])').waitFor();
      const dark = await group.evaluate(choiceStyle);
      assert.deepEqual(light.geometry,dark.geometry,selector);
      await page.selectOption('#theme','light');
      await $('html[data-theme="light"]').waitFor();
      const result = await group.evaluate(node => {
        const items = [...node.querySelectorAll('button')];
        return {
          pressed:items.map(b=>b.getAttribute('aria-pressed')),
          grid:getComputedStyle(node).display,
          widths:items.map(b=>b.offsetWidth),
        };
      });
      assert.deepEqual(result.pressed, [String(i===0),String(i===1)],selector);
      assert.equal(result.grid,'grid',selector);
      assert.ok(result.widths[0]>0 && Math.abs(result.widths[0]-result.widths[1])<=1,selector);
    }
  };
  // Compare the same media using the production queue and the original integrated design.
  await page.goto(url+'?version=current#batch');
  await $('#batchQueueCount:has-text("1:12:08")').waitFor();
  const names = () => $('#batchQueue .batch-file-name').allTextContents();
  const batchLayout = () => $('#pageBatch').evaluate(root =>
    ['#batchQueueCard','#batchQueue','.batch-row','#batchDropZone','.batch-shared-settings'].map(selector => {
      const {x,y,width,height} = root.querySelector(selector).getBoundingClientRect();
      return [x,y,width,height];
    }));
  const samples = ['访谈-第一期.mp4','访谈-第二期.mp4','播客-番外.m4a'];
  assert.deepEqual(await names(), samples);
  assert.ok(await $('#batchSource').isEnabled());
  assert.equal(await $('#batchKeyStatus').getAttribute('data-state'),'configured');
  const currentLayout = await batchLayout();
  await screenshot('p4-batch-current');
  await $('#batchSource').selectOption('术语访谈');
  await $('#batchOptions:has-text("热词")').waitFor();
  await $('#batchSource').selectOption('两分钟试转');
  await $('#batchOptions.limited').waitFor();
  assert.equal(await $('#testRun').isChecked(),false);
  await $('#batchSource').selectOption('');
  await $('#batchQueue .batch-grip').first().press('ArrowDown');
  assert.deepEqual(await names(), [samples[1],samples[0],samples[2]]);
  await page.locator('[data-version=integrated]').click();
  await $('#reviewBatchSource').waitFor();
  assert.deepEqual(await names(), samples);
  const referenceLayout = await batchLayout();
  const deviation = Math.max(...currentLayout.flatMap((box,i) => box.map((v,j)=>Math.abs(v-referenceLayout[i][j]))));
  assert.ok(deviation<=1, JSON.stringify({currentLayout,referenceLayout}));
  console.log('P4 desktop layout: largest difference from design', deviation, 'px');
  await screenshot('p4-batch-integrated');
  await page.goto(url+'?version=current#queue');
  await $('#batchQueue .running progress[value="3"]').waitFor();
  assert.equal(await $('#batchSource').isEnabled(),false);
  assert.equal(await $('#batchQueue .done').first().isVisible(),true);
  await page.selectOption('#theme','dark');
  await $('html:not([data-theme="light"])').waitFor();
  await $('#pageBatch').evaluate(async node => {
    await Promise.allSettled(node.getAnimations({subtree:true}).filter(a=>a instanceof CSSTransition).map(a=>a.finished));
  });
  await screenshot('p4-queue-current');
  await $('#stopBatch').click();
  await $('#startBatch').waitFor();
  assert.equal(await $('#batchQueue .batch-row.cancelled').count(),2);
  await $('#startBatch').click();
  await $('#batchConfirmYes').click();
  await $('#batchOpenReport').waitFor({timeout:10000});
  assert.equal(await $('#batchQueue .batch-row.done').count(),3);
  console.log('P4: shared samples, production sorting, stages, cancellation and skip-completed restart');

  await open('match');
  assert.equal(await page.locator('#theme').inputValue(),'light');
  await $('#matchOptions[open]').waitFor();
  assert.ok(await $('#matchOptions .flip #postprocessCleanMarkdownSymbols').isVisible());
  assert.ok((await $('#matchOptions .flip + .hint').innerText()).includes('行内代码和高亮标记'));
  await verifyChoices('#matchOptions .choices');
  await verifyChoices('.choices:has(#postprocessScriptModeText)');
  assert.ok(await $('#postprocessScriptText').isVisible());
  await $('#postprocessScriptModeFile').click();
  await $('#pickPostprocessScript svg use[href="#i-folder"]').waitFor({state:'attached'});
  assert.ok(await $('#pickPostprocessScript').getAttribute('aria-label'));
  await $('#toolboxPathToggle').click();
  await $('#toolboxInputPath').fill('');
  await $('#toolboxInputPath').blur();
  await $('#pickToolboxInput').click();
  await $('#toolboxPathToggle').click();
  assert.equal(await $('#toolboxInputName').inputValue(),await $('#toolboxInputPath').inputValue());
  await screenshot('match');
  await tab('ScriptAlignment').click();
  await verifyChoices('.choices:has(#toolboxTimestampScriptModeText)');
  await tab('Alignment').click();
  await verifyChoices('#toolboxRecordingInputMode + .choices');
  await verifyChoices('.choices:has(#toolboxAlignmentScriptModeText)');
  console.log('Five choice groups: both states');

  await $('#navAI').click();
  assert.equal(await $('#navAI').innerText(),'AI');
  assert.equal(await $('#navAI svg path').count(),2);
  await tab('Proofread').click();
  await tab('Proofread').press('Home');
  assert.equal(await tab('Combo').getAttribute('aria-selected'),'true');
  await $('#comboPresetSelect').waitFor();
  await $('#comboBold').click();
  assert.equal(await $('#comboBold').getAttribute('role'),'switch');
  await tab('Combo').press('End');
  assert.equal(await tab('Custom').getAttribute('aria-selected'),'true');
  await tab('Proofread').click();
  await $('#openLlmSettings').waitFor();
  await $('#toolboxLlmPanel .builtin-prompt summary').click();
  await $('#postprocessTaskPrompt').waitFor();
  await $('#toolboxLlmPanel .builtin-prompt summary').click();
  assert.equal(await $('label[for=toolboxInputName]').innerText(),'处理字幕');
  assert.equal(await $('label[for=postprocessProvider]').innerText(),'AI 模型');
  await $('#postprocessProvider').selectOption('qwen');
  assert.match(await $('#postprocessProvider option:checked').innerText(),/qwen-plus/);
  assert.ok(await $('#postprocessKeyStatus').isVisible());
  await $('#openLlmSettings').click();
  await $('#asrApiSheet[open] #llmProvider').waitFor();
  assert.equal(await $('#pageSettings').isVisible(),false);
  assert.equal(await $('#llmProvider').inputValue(),'qwen');
  await $('#asrApiSheet footer button').click();
  await $('#settingsLlmPanel #llmSettingsSection').waitFor({state:'attached'});
  assert.equal(await $('#postprocessProvider').inputValue(),'qwen');
  assert.equal(await tab('Proofread').getAttribute('aria-selected'),'true');
  await $('#toolboxInputName').selectOption({index:1});
  const source = await $('#toolboxInputName').inputValue();
  await $('#p2Run').click();
  assert.ok((await $('#p2Meta').innerText()).includes('qwen-plus'));
  await $('#p2Close').click();
  assert.equal(await $('#toolboxInputPath').inputValue(),source);
  await $('#p2Run').click();
  await $('#p2Next').click();
  assert.equal(await tab('Llm').getAttribute('aria-selected'),'true');
  await $('#postprocessMergeBilingual').check();
  await $('#postprocessBilingualOrder').selectOption('original_first');
  await $('#p2Run').click();
  assert.equal((await $('#p2After').textContent()).split('\n').length,2);
  await page.keyboard.press('Escape');
  await $('#p2Result').waitFor({state:'hidden'});
  const result = await $('#toolboxInputName').inputValue();
  assert.notEqual(result,source);
  await $('#navToolbox').click();
  await tab('Replace').click();
  assert.equal(await $('#toolboxInputPath').inputValue(),result);
  await $('#navAI').click();
  assert.equal(await $('#toolboxInputName').inputValue(),result);
  assert.equal(await tab('Llm').getAttribute('aria-selected'),'true');
  console.log('Model settings, prompt, AI navigation and result handoff');

  await $('#toolboxAutoAvailable').uncheck();
  await $('#navTranscribe').click();
  await $('#pageTranscribe').waitFor();
  await $('[data-auto-step-row="translate"].hidden').waitFor({state:'attached'});
  await $('#navAI').click();
  await $('#postprocessProvider').waitFor();
  assert.equal(await $('#toolboxInputName').inputValue(),result);
  assert.equal(await tab('Llm').getAttribute('aria-selected'),'true');
  assert.equal(await $('#toolboxAutoAvailable').isChecked(),false);
  await $('#toolboxAutoAvailable').check();
  await $('#navTranscribe').click();
  await $('[data-auto-step-row="translate"]:not(.hidden)').waitFor({state:'attached'});
  await $('#navToolbox').click();
  await $('#toolboxInputName').waitFor();
  assert.equal(await tab('Replace').getAttribute('aria-selected'),'true');
  console.log('P1 ↔ P2: retained input, selected tool and bookmarks');

  const groups = {
    navToolbox:['Match','Replace','Ocr','Timestamps','ScriptAlignment','BurnSubtitle','Alignment','ExtractAudio','Waveform'],
    navAI:['Combo','Cleanup','Proofread','Resegment','Llm','Custom']
  };
  const pinned = new Set(['Match','Replace','Ocr','BurnSubtitle','Cleanup','Proofread','Resegment','Llm']);
  for (const [width,theme] of [[1040,'light'],[884,'dark'],[660,'light'],[390,'dark'],[320,'light']]) {
    await page.setViewportSize({width,height:960});
    await page.selectOption('#theme',theme);
    for (const [nav,items] of Object.entries(groups)) {
      await $('#'+nav).click();
      assert.equal(await $('#toolboxToolNav .toolbox-tab:visible').count(),items.length);
      for (const name of items) {
        const key = width + ' / ' + name;
        await tab(name).click();
        assert.equal(await $('#appNav .nav-item.active').count(),1,key);
        assert.equal(await $('#'+nav).getAttribute('aria-current'),'page',key);
        assert.equal(await tab(name).getAttribute('aria-selected'),'true',key);
        const panel = await tab(name).getAttribute('aria-controls');
        assert.ok(await $('#'+panel).isVisible(),key);
        const hint = $('#toolHeading + .toolbox-panel-hint');
        assert.equal(await hint.isVisible(),true,key);
        assert.equal(await $('#'+panel+' > .toolbox-panel-hint').count(),0,key);
        if (nav==='navAI') {
          if (name==='Combo') {
            const title = await $('.combo-tasks legend').boundingBox(), options = await $('.combo-task-options').boundingBox();
            assert.ok(options.y-title.y-title.height >= 8 && Math.abs(title.x-options.x) < 1,key);
          }
          const rows = await $('#toolboxLlmPanel .ai-option:visible').evaluateAll(labels=>labels.map(label=>{
            const [title,desc,control] = [...label.children].map(node=>node.getBoundingClientRect());
            return Math.abs(title.x-desc.x) < 1 && desc.top-title.bottom >= 8 &&
              control.left-Math.max(title.right,desc.right) >= 8 &&
              Math.abs(control.top+control.bottom-title.top-desc.bottom) < 2;
          }));
          assert.equal(rows.length,name==='Llm'?5:name==='Cleanup'?3:2,key);
          assert.ok(rows.every(Boolean),key);
        }
        {
          assert.match(await hint.innerText(),/\p{Script=Han}/u,key);
          const titleBox = await $('#toolHeading').boundingBox(), hintBox = await hint.boundingBox();
          if (width >= 390 || hintBox.y < titleBox.y+titleBox.height) {
            assert.ok(hintBox.height < titleBox.height,key);
            assert.ok(hintBox.x-titleBox.x-titleBox.width >= 8,key);
            assert.ok(Math.abs(hintBox.y+hintBox.height/2-titleBox.y-titleBox.height/2) < 1,key);
          } else {
            assert.ok(hintBox.y-titleBox.y-titleBox.height >= 8,key);
            assert.ok(Math.abs(hintBox.x-titleBox.x) < 1,key);
          }
          if (pinned.has(name)) {
            const pinBox = await $('.toolbox-pin-footer').boundingBox();
            assert.ok(pinBox.x >= hintBox.x+hintBox.width+8 || pinBox.y >= hintBox.y+hintBox.height+8,key);
          }
        }
        if (['Match','ScriptAlignment','Alignment'].includes(name)) {
          await checkChoiceLayout(panel,name==='ScriptAlignment'?1:2,key);
        }
        assert.equal(await $('#toolboxPanelSlot .check-field input[type=checkbox]:visible:not([role=switch])').count(),0,key);
        assert.equal(await $('#toolboxInputName').isVisible(),nav==='navAI'||['Match','Replace','Ocr','Timestamps'].includes(name),key);
        assert.equal(await $('.toolbox-action-slot button.primary:visible').count(),1,key);
        const overflows = await $('body').evaluate(body => [
          body.ownerDocument.documentElement,body,...body.querySelectorAll('.topbar,#pageToolbox,.toolbox-sticky,.toolbox-content,.toolbox-footer,.toolbox-panel,.subtitle-source,.llm-title-row')
        ].filter(el => el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.id||el.className||el.nodeName));
        assert.deepEqual(overflows,[],key);
        if (width === 1040 || width === 390) await screenshot(`${width}-${name}`);
        const pin = $('#toolboxAutoAvailable');
        assert.equal(await pin.isVisible(),pinned.has(name),key);
        if (pinned.has(name) && [1040,390].includes(width)) {
          for (const checked of [true,false,true]) {
            if (await pin.isChecked() !== checked) await $('.toolbox-pin-footer').click();
            assert.equal(await pin.isChecked(),checked,key);
            assert.equal(await tab(name).locator('.step-bookmark').isVisible(),checked,key);
            const mark = await pin.evaluate(el=>getComputedStyle(el.parentElement,'::after').clipPath);
            assert.ok(mark.startsWith('polygon('),key);
            assert.equal(mark.includes('14%'),!checked,key);
          }
        }
      }
    }
    console.log(`15 tools · ${width}px · ${theme}`);
  }
  // 切换评审版本应跟随当前工具，试跑控件只属于整合稿。
  await tab('Custom').click();
  await page.waitForFunction(() => document.querySelector('#scene').value === 'ai8');
  for (const version of ['current', 'integrated']) {
    await page.locator(`[data-version="${version}"]`).click();
    await $('#toolboxCustomTab[aria-selected=true]').waitFor();
    assert.equal(await $('#navAI').count(),1);
    assert.equal(await $('#toolboxAutoAvailable').count(),1);
    assert.equal(await $('#pageToolbox .choices').count(),5);
    assert.equal(await $('#p2Run').count(),version==='current'?0:1);
    await $('#navToolbox').click();
    await tab('Match').click();
    await $('#navAI').click();
    assert.equal(await tab('Custom').getAttribute('aria-selected'),'true');
    assert.ok(await tab('Custom').evaluate(el => {
      const tab = el.getBoundingClientRect(), nav = el.closest('.toolbox-directory').getBoundingClientRect();
      return tab.left >= nav.left-1 && tab.right <= nav.right+1;
    }),version);
    await page.waitForFunction(() => document.querySelector('#scene').value === 'ai8');
  }
  console.log('Current ↔ integrated: same tool, one set of controls, narrow selection visible');
  await page.setViewportSize({width:1040,height:920});
  await page.selectOption('#scene','settings');
  await $('[data-startup-page=transcribe][aria-pressed=true]').waitFor();
  await page.locator('[data-version=current]').click();
  await $('[data-startup-page=workbench]').click();
  // The sandbox reports a saved preference asynchronously to the review window.
  await page.waitForFunction(() => startupPage === 'workbench');
  await page.locator('[data-version=integrated]').click();
  await $('[data-startup-page=workbench][aria-pressed=true]').waitFor();
  await $('#settingsAppearance').waitFor();
  assert.equal(await $('.theme-choice').count(),3);
  assert.equal(await $('#settingsGeneralPanel .settings-toggle').count(),9);
  await screenshot('startup-settings');
  await $('#themeDark').click();
  await $('#themeDark[aria-pressed=true]').waitFor();
  await $('#interfaceZoom').selectOption('110');
  assert.equal(await $('html').evaluate(node=>node.style.zoom),'110%');
  await $('#interfaceLanguage').selectOption('en');
  await $('html[lang="en"]').waitFor();
  assert.equal(await $('#themeSystem').innerText(),'Use system theme');
  assert.equal(await $('label[for="interfaceZoom"]').innerText(),'Interface zoom');
  await $('#interfaceLanguage').selectOption('zh');
  await $('#interfaceZoom').selectOption('100');
  await $('#themeLight').click();
  await $('#reopenLastProject').click();
  assert.equal(await $('#reopenLastProject').isChecked(),false);
  await $('#reopenLastProject').click();
  await $('#settingsProcessingTab').click();
  await $('#gapSplit').fill('825');
  await $('#postprocessExtraSplitPunctuation').fill('。\n！');
  await $('#resetSegmentation').click();
  assert.equal(await $('#gapSplit').inputValue(),'');
  assert.equal(await $('#postprocessExtraSplitPunctuation').inputValue(),'。\n！');
  await $('#settingsLlmTab').click();
  await $('#llmVerification').waitFor();
  assert.ok(['verified','unverified'].includes(await $('#llmVerification').getAttribute('data-state')));
  await $('#llmModel').fill('preview-model');
  assert.equal(await $('#llmVerification').innerText(),'未保存');
  await $('#settingsRuntimeTab').click();
  assert.equal(await $('#runtimeComponents .component-row').count(),4);
  const missingIcons=await $('.settings-panel use').evaluateAll(nodes=>nodes
    .map(node=>node.getAttribute('href'))
    .filter(ref=>!ref||!document.getElementById(ref.slice(1))));
  assert.deepEqual(missingIcons,[],'Missing settings icons in the integrated preview');
  await $('#ffmpegDir').waitFor();
  await $('#ocrSettingsSection > summary').click();
  await $('#ocrRuntimePath').waitFor();
  const ocrHint=await $('[data-i18n=settings_ocr_hint]').innerText();
  assert.equal((await $('#ocrSettingsSection').innerText()).split(ocrHint).length,2);
  await $('#ocrSettingsSection > summary').click();
  await $('#localRuntimePanel > summary').click();
  await $('#localRuntimePath').waitFor();
  await $('#manageAlignmentModels').click();
  await $('#alignmentSettingsTitle').waitFor();
  await $('#settingsAboutTab').click();
  await $('.about-mascot').evaluate(image=>image.decode());
  await $('#aboutTutorial').waitFor();
  await $('#aboutCheckUpdates').click();
  assert.equal(await $('#aboutUpdateStatus').innerText(),'离线预览不会检查更新。');
  await $('#settingsGeneralTab').click();
  console.log('Integrated settings: appearance, preferences, segmentation, AI verification and runtime');
  await page.selectOption('#scene','startup');
  await $('#pageWorkbench').waitFor();
  const logo = await $('.workbench-logo').evaluate(async img => {
    await img.decode();
    const box = img.getBoundingClientRect(), title = document.querySelector('#workbenchTitle').getBoundingClientRect();
    return {width:box.width, offset:(box.left+box.right-title.left-title.right)/2, gap:title.top-box.bottom};
  });
  assert.ok(logo.width >= 120 && Math.abs(logo.offset) < 1 && logo.gap >= 8,JSON.stringify(logo));
  await screenshot('startup-workbench');
  await page.locator('[data-version=current]').click();
  await $('#pageWorkbench').waitFor();
  await $('#settingsButton').click();
  await $('[data-startup-page=transcribe]').click();
  await page.waitForFunction(() => startupPage === 'transcribe' && document.querySelector('#scene').value === 'settings');
  await page.selectOption('#scene','startup');
  await $('#pageTranscribe').waitFor();
  await page.locator('[data-version=integrated]').click();
  await $('#pageTranscribe').waitFor();
  console.log('Startup preference and centered Workbench logo',logo);

  // Workbench tiles used to bypass the new toolbox and show the snapshot's stacked fields.
  await page.selectOption('#scene','workbench');
  await $('#pageWorkbench').waitFor();
  await $('[data-intent=retakes]').click();
  await $('#toolboxInputName').waitFor({state:'attached'});
  await $('[data-recording-mode=recording][aria-pressed=true]').waitFor();
  await checkChoiceLayout('toolboxAlignmentPanel',2,'Workbench / retakes');
  await screenshot('workbench-retakes');
  await $('#toolboxAlignmentScriptModeText').click();
  await $('#toolboxAlignmentScriptText').fill('保留校对文稿');
  await $('#navWorkbench').click();
  await $('#pageWorkbench').waitFor();
  await $('[data-intent=script]').click();
  await $('#toolboxScriptAlignmentPanel').waitFor();
  await page.waitForFunction(()=>document.querySelector('#scene').value==='script');
  await checkChoiceLayout('toolboxScriptAlignmentPanel',1,'Workbench / script');
  await $('#navWorkbench').click();
  await $('#pageWorkbench').waitFor();
  await $('[data-intent=retakes]').click();
  await $('#toolboxAlignmentScriptText').waitFor();
  assert.equal(await $('#toolboxAlignmentScriptText').inputValue(),'保留校对文稿');
  await page.selectOption('#scene','onboarding');
  await $('[data-go=asr]').click();
  await checkChoiceLayout('pageOnboarding',1,'Guide / task');
  await $('[data-go=home]').click();
  await $('[data-go=align]').click();
  await $('#toolboxScriptAlignmentPanel').waitFor();
  await checkChoiceLayout('toolboxScriptAlignmentPanel',1,'Guide / script');
  await tab('Alignment').click();
  await checkChoiceLayout('toolboxAlignmentPanel',2,'Guide / retakes');
  console.log('Workbench and guide: inline choices and retained draft');

  await page.selectOption('#scene','ready');
  await $('#reviewKeyLink').click();
  await $('.review-model-tabs button:last-child').click();
  await $('#qwenAudioHotwords').waitFor();
  await checkChoiceLayout('qwenAudioHotwordsField',1,'Model drawer / hotwords');
  await page.keyboard.press('Escape');
  await $('#navToolbox').click();
  await $('#toolboxInputName').waitFor({state:'attached'});
  await tab('Match').click();
  await $('#toolboxAutoAvailable').check();
  await $('#navTranscribe').click();
  await $('#pageTranscribe').waitFor();
  await $('#configureAutoMatch').click();
  await $('#postprocessSheetBody #matchOptions summary').click();
  await checkChoiceLayout('postprocessSheetBody',2,'Transcription drawer / match');
  assert.ok((await $('#matchOptions .flip + .hint').innerText()).includes('行内代码和高亮标记'));
  console.log('Model and transcription drawers: inline sources and matching options');
  for (const version of ['current','integrated']) {
    await page.goto(url + '?version=' + version + '#projects');
    await $('#recentProjectList .recent-project-row:visible').first().waitFor();
    assert.equal(await $('#recentProjectList .recent-project-row:visible').count(),4);
    await $(version==='current' ? '#showMoreProjects' : '#reviewShowProjects').click();
    assert.equal(await $('#recentProjectList .recent-project-row:visible').count(),12);
    await $('#recentProjectSearch').fill('第 5 讲');
    await $('#recentProjectList .missing button').first().click();
    await $('#recentProjectList .recent-project-row:not(.missing)').waitFor();
    await page.goto(url + '?version=' + version + '#subtitles');
    await $('#serverMediaHint').waitFor();
    assert.match(await $('#jsonPath').inputValue(),/纯字幕示例/);
    assert.equal(await $('#serverRememberMedia').isVisible(),false);
    await screenshot('projects-subtitles-' + version);
    await page.goto(url + '?version=' + version + '#editor-settings');
    await $('#reopenLastProject').waitFor();
    assert.equal(await $('#recentProjectsSettings input[type=checkbox]').count(),2);
  }
  console.log('P5 projects, media, history and editor preferences in both versions');
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
