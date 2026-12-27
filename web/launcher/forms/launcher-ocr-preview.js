// The numeric fields are the source of truth in both Toolbox and the automatic
// processing drawer. A drag updates all four fields live, then commits once.
export function createOcrPreview($, t) {
  const frame = $("ocrPreview");
  const selection = $("ocrSelection");
  const mode = $("ocrRegionMode");
  const fields = ["X1", "Y1", "X2", "Y2"].map(key => $("ocrRegion" + key));
  const threshold = $("ocrThreshold");
  const range = $("ocrThresholdRange");
  const read = () => fields.map(input => input.valueAsNumber);
  const clamp = (value, lower, upper) => Math.max(lower, Math.min(upper, value));
  let drag = null;
  let customUsed = false;

  function invalidRegion() {
    if (mode.value !== "custom_region") return "";
    const [left, top, right, bottom] = read();
    const invalid = fields.find(input => !(input.valueAsNumber >= 0 && input.valueAsNumber <= 100));
    if (invalid) return invalid.id;
    if (left >= right) return "ocrRegionX2";
    if (top >= bottom) return "ocrRegionY2";
    return "";
  }

  function draw() {
    const custom = mode.value === "custom_region";
    const error = invalidRegion();
    $("ocrCustomRegion").classList.toggle("hidden", !custom);
    frame.classList.toggle("editable", custom);
    selection.hidden = Boolean(error);
    $("ocrBoundsError").textContent = error ? t("ocr_region_invalid") : "";
    $("ocrBoundsError").classList.toggle("visible", Boolean(error));
    for (const input of fields) input.setAttribute("aria-invalid", String(input.id === error));
    if (error) return;
    const [left, top, right, bottom] = custom ? read() : [0, mode.value === "bottom30" ? 70 : 0, 100, 100];
    selection.style.inset = `${top}% ${100 - right}% ${100 - bottom}% ${left}%`;
  }

  function showDecision() {
    const value = threshold.valueAsNumber;
    const valid = value >= 0 && value <= 1;
    $("ocrExample").classList.toggle("hidden", !valid);
    $("ocrThresholdError").textContent = valid ? "" : t("toolbox_ocr_threshold_invalid");
    $("ocrThresholdError").classList.toggle("visible", !valid);
    threshold.setAttribute("aria-invalid", String(!valid));
    threshold.classList.toggle("invalid", !valid);
    if (!valid) return;
    range.value = threshold.value;
    const disable = value <= 0.75;
    $("ocrDecision").textContent = t(disable ? "ocr_disable" : "ocr_keep");
    $("ocrDecision").classList.toggle("keep", !disable);
  }

  function inputThreshold(value) {
    threshold.value = value;
    threshold.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function hit(event) {
    if (mode.value !== "custom_region" || selection.hidden || mode.disabled) return "";
    const { clientX: x, clientY: y } = event;
    const r = selection.getBoundingClientRect();
    const pad = event.pointerType === "touch" ? 12 : 7;
    if (x < r.left - pad || x > r.right + pad || y < r.top - pad || y > r.bottom + pad) return "";
    const px = Math.min(pad, r.width * .28);
    const py = Math.min(pad, r.height * .28);
    const vertical = y <= r.top + py ? "n" : y >= r.bottom - py ? "s" : "";
    const horizontal = x <= r.left + px ? "w" : x >= r.right - px ? "e" : "";
    return vertical + horizontal || "move";
  }

  function update(values) {
    fields.forEach((input, i) => { input.value = String(values[i]); });
    draw();
  }

  function move(event) {
    if (event.pointerId !== drag?.id) return;
    const { edge, start, x, y, size } = drag;
    const dx = Math.round((event.clientX - x) * 100 / size.width);
    const dy = Math.round((event.clientY - y) * 100 / size.height);
    const [l, u, r, b] = start;
    if (edge === "move") {
      const mx = clamp(dx, -l, 100 - r);
      const my = clamp(dy, -u, 100 - b);
      update([l + mx, u + my, r + mx, b + my]);
    } else {
      // Keep at least a one-percent span, or the original span for finer manual input.
      const w = Math.min(1, r - l), h = Math.min(1, b - u);
      update([
        edge.includes("w") ? clamp(l + dx, 0, r - w) : l,
        edge.includes("n") ? clamp(u + dy, 0, b - h) : u,
        edge.includes("e") ? clamp(r + dx, l + w, 100) : r,
        edge.includes("s") ? clamp(b + dy, u + h, 100) : b,
      ]);
    }
  }

  function finish(cancel) {
    if (!drag) return;
    const { id, start } = drag;
    drag = null;
    if (frame.hasPointerCapture(id)) frame.releasePointerCapture(id);
    frame.style.cursor = "";
    frame.classList.remove("dragging");
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("blur", cancelDrag);
    if (cancel) update(start);
    else if (read().some((value, i) => value !== start[i])) {
      fields[0].dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function cancelDrag() { finish(true); }
  function escape(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
  }

  frame.addEventListener("pointerdown", event => {
    const edge = hit(event);
    if (!edge || drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    frame.setPointerCapture(event.pointerId);
    drag = { edge, id: event.pointerId, x: event.clientX, y: event.clientY, start: read(), size: frame.getBoundingClientRect() };
    frame.classList.add("dragging");
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancelDrag);
  });
  frame.addEventListener("pointermove", event => {
    const edge = drag?.edge || hit(event);
    frame.style.cursor = !edge ? "" : edge === "move" ? (drag ? "grabbing" : "grab") : edge + "-resize";
    move(event);
  });
  frame.addEventListener("pointerup", event => {
    if (event.pointerId !== drag?.id) return;
    move(event);
    finish(false);
  });
  for (const type of ["lostpointercapture", "pointercancel"]) {
    frame.addEventListener(type, event => { if (event.pointerId === drag?.id) cancelDrag(); });
  }
  mode.addEventListener("change", () => {
    // Start a new custom crop on the subtitle band. Restored crops always win.
    if (!customUsed && mode.value === "custom_region" && read().join(",") === "0,0,100,100") {
      fields[1].value = "70";
    }
  });
  for (const input of fields) input.addEventListener("input", draw);
  threshold.addEventListener("input", showDecision);
  range.addEventListener("input", () => inputThreshold(range.value));
  $("ocrThresholdReset").addEventListener("click", () => inputThreshold(threshold.defaultValue));
  return {
    invalidRegion,
    render() {
      if (mode.value === "custom_region") customUsed = true;
      draw();
      showDecision();
    },
  };
}
