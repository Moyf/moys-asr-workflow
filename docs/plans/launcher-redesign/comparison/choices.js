function setupToolboxChoices() {
  const hotwords = document.getElementById("qwenAudioHotwordsField");
  const title = document.querySelector("#qwenAudioHotwordsSection > h3");
  title.id = "qwenAudioHotwordsLabel";
  hotwords.prepend(title);
  const source = hotwords.querySelector(".segmented");
  source.classList.add("choices");
  source.setAttribute("aria-labelledby", title.id);

  // Match the current field structure without replacing the original label or live filename.
  const label = document.getElementById("toolboxAlignmentScriptLabel");
  const heading = label.closest(".toolbox-input-heading");
  const name = document.getElementById("toolboxAlignmentScriptName");
  if (heading) {
    heading.replaceWith(label);
    label.parentElement.querySelector(".segmented").after(name);
  }
  const recording = document.getElementById("toolboxRecordingInputMode");
  const recordingLabel = recording.labels[0];
  recordingLabel.id = "recordingInputLabel";
  recording.parentElement.querySelector(".hint").style.removeProperty("margin-top");
  const buttons = document.createElement("div");
  buttons.className = "choices";
  buttons.setAttribute("role", "group");
  buttons.setAttribute("aria-labelledby", recordingLabel.id);
  for (const option of recording.options) {
    const button = document.createElement("button");
    button.type = "button";
    button.onclick = () => {
      recording.value = option.value;
      recording.dispatchEvent(new Event("change", { bubbles:true }));
    };
    buttons.append(button);
  }
  recording.after(buttons);
  function syncRecording() {
    Array.from(buttons.children).forEach((button, i) => {
      const option = recording.options[i];
      button.textContent = option.textContent;
      button.disabled = recording.disabled || option.disabled;
      button.setAttribute("aria-pressed", String(option.selected));
    });
  }
  recording.addEventListener("change", syncRecording);
  new MutationObserver(syncRecording).observe(recording, {
    attributes:true, attributeFilter:["disabled"], subtree:true, childList:true
  });
  return enabled => {
    recording.classList.toggle("hidden", enabled);
    buttons.classList.toggle("hidden", !enabled);
    document.querySelectorAll("#pageToolbox .segmented").forEach(el => el.classList.toggle("choices", enabled));
    syncRecording();
  };
}
