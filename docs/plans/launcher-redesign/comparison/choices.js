function setupToolboxChoices() {
  const recording = document.getElementById("toolboxRecordingInputMode");
  const buttons = document.createElement("div");
  buttons.className = "choices";
  buttons.setAttribute("role", "group");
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
    buttons.setAttribute("aria-label", recording.labels[0].textContent);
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
