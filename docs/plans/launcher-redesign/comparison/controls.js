  // Keep the real Launcher controls, handlers and translated strings.
  const directory=nav.parentElement, heading=$("workspaceHeading")||document.createElement("h2");
  heading.className="workspace-heading";
  directory.prepend(heading);
  const settingsLink=$("openLlmSettings"), settingsHome=settingsLink.parentElement;
  const compareButtons=window.p2Preview?[]:[$("openTranscriptCompare"),$("openTimestampCompare")];
  const fieldRows=Array.from($("toolboxPanel").querySelectorAll('button[id^="pick"]')).filter(b=>b.closest('.path-row,.input-action-row'));
  const originalPicker = $("pickToolboxInput").cloneNode(true);
  const checkboxesInPanels=window.p2Preview?[]:Array.from(slot.querySelectorAll('label.check-field > input[type="checkbox"]')).filter(el=>el!==pinToggle);
  const originalRoles=new Map(checkboxesInPanels.map(el=>[el,el.getAttribute("role")]));
  const panelSymbol=id=>{
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("class","i");svg.setAttribute("aria-hidden","true");
    const use=document.createElementNS(svg.namespaceURI,"use");use.setAttribute("href","#i-"+id);
    svg.append(use);return svg;
  };
  const modelLabel=document.createElement("h3");
  modelLabel.className="model-heading";
  if(!window.p2Preview)titleRow.before(modelLabel);
  const modelIcon=panelSymbol("brain");
  const info=llmPanel.querySelector(".toolbox-panel-hint");
  const holder=info.nextElementSibling;
  const llmCopy={combo:"combo",ai_cleanup:"cleanup",proofread:"proofread",resegment:"resegment",translate_en:"translate",translate_zh:"translate",custom:"custom"};
  function renderControls(split,llm){
    heading.hidden=!split;
    modelLabel.hidden=!split;
    details.classList.toggle("tune",split);
    details.classList.toggle("builtin-prompt",split);
    directory.classList.toggle("ai-directory",split&&llm);
    compareButtons.forEach((button,i)=>{
      button.textContent=tr(button.dataset.i18n);
      if(split)button.prepend(panelSymbol(i?"clock":"doc"));
    });
    for(const b of fieldRows){
      if(window.p2Preview && b.id==="pickToolboxInput")continue;
      const control=b.closest(".path-row,.input-action-row");
      const field=control.querySelector("input");
      if(!field)continue;
      control.classList.toggle("workspace-file",split);
      control.querySelector(":scope > svg.workspace-symbol")?.remove();
      if(b.id==="pickOcrVideo" || (b.id==="pickToolboxInput" && (!split || currentTool==="ocr"))){
        control.classList.remove("workspace-file");
        if(b.id==="pickToolboxInput"){
          b.replaceChildren(...originalPicker.cloneNode(true).childNodes);
          b.querySelector("span").textContent=tr("choose");
        }
        b.setAttribute("aria-label",tr(b.dataset.i18nAriaLabel || "choose"));
        continue;
      }
      const caption=tr(b.dataset.i18n||"choose");
      b.textContent=caption;
      if(split){
        const icon=panelSymbol(/media|video/i.test(field.id)?"play":"doc");
        icon.classList.add("workspace-symbol");
        control.prepend(icon);
        const description=field.labels?.[0]?.textContent.trim()||field.placeholder;
        b.setAttribute("aria-label",[caption,description].filter(Boolean).join(" · "));
        b.setAttribute("data-tooltip-focus","");
        b.replaceChildren(panelSymbol("folder"));
      }else{
        b.removeAttribute("data-tooltip-focus");b.removeAttribute("aria-label");
      }
    }
    for(const box of checkboxesInPanels){
      const inDrawer=!!box.closest("#postprocessSheetBody");
      box.classList.toggle("auto-head-switch",inDrawer);
      const role=split||inDrawer?"switch":originalRoles.get(box);
      if(role)box.setAttribute("role",role);else box.removeAttribute("role");
    }
    if(split){
      heading.textContent=tr(llm?"workspace_ai":"toolbox_title");
      if(!window.p2Preview){
        modelLabel.textContent=tr("workspace_model");
        titleRow.insertBefore(modelIcon,$("postprocessProviderStatus"));
        if(settingsLink.parentElement!==titleRow)titleRow.append(settingsLink);
        settingsLink.replaceChildren(panelSymbol("gear"),tr("workspace_settings"));
        settingsLink.setAttribute("aria-label",tr("toolbox_open_settings"));
        settingsLink.setAttribute("data-tooltip-focus","");
      }
      const readOnly=document.createElement("small");
      readOnly.textContent=tr("workspace_readonly");
      summary.replaceChildren(panelSymbol("book"),tr("workspace_builtin"),readOnly);
      const note=tr("workspace_pin_hint");
      footer.dataset.title=note;pinToggle.dataset.title=note;
      pinToggle.setAttribute("aria-description",note);
      if(!window.p2Preview){
        if(info.previousElementSibling!==null)llmPanel.prepend(info);
        info.textContent=tr("workspace_"+(llmCopy[currentOperation]||"custom"));
      }
    }else{
      if(!window.p2Preview){
        if(settingsLink.parentElement!==settingsHome)settingsHome.append(settingsLink);
        settingsLink.textContent=tr("toolbox_open_settings");
        settingsLink.removeAttribute("aria-label");settingsLink.removeAttribute("data-tooltip-focus");
        modelIcon.remove();
      }
      pinToggle.removeAttribute("aria-description");
      if(info.nextElementSibling!==holder)holder.before(info);
      info.textContent=tr(currentStep && llm ? "workspace_"+(llmCopy[currentOperation]||"custom") : "toolbox_llm_hint");
    }
  }
