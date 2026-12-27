// A drag out of a control can produce a click on its common ancestor, even
// when the press started inside the dialog. Only accept a complete backdrop
// gesture, and wait for click so it cannot land on a control underneath.
export function initDialogDismissal() {
  let press = null;
  let release = null;
  function reset() { press = release = null; }

  function surface(target) {
    if (!(target instanceof Element)) return null;
    if (target instanceof HTMLDialogElement) {
      return target.open && target.getAttribute('closedby') !== 'none' ? target : null;
    }
    // These covers have their own cancel handlers (including unsaved edits).
    return target.matches('.modal-mask.show, .modal-backdrop, .postprocess-scrim.open') ? target : null;
  }

  function outside(target, event) {
    const { clientX: x, clientY: y } = event;
    if (target instanceof HTMLDialogElement) {
      // The browser retargets both ::backdrop and interior padding to dialog.
      const rect = target.getBoundingClientRect();
      return x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom;
    }
    // Touch may implicitly capture the pointer on the original cover.
    return document.elementFromPoint(x, y) === target;
  }

  function cancel(dialog) {
    // Follow Escape, including a veto while busy and "review later" flows.
    if (typeof dialog.requestClose === 'function') dialog.requestClose();
    else if (dialog.dispatchEvent(new Event('cancel', { cancelable: true })) && dialog.open) dialog.close();
  }

  document.querySelectorAll('button[data-dialog-close]').forEach(button => {
    const dialog = button.closest('dialog');
    if (dialog) button.addEventListener('click', () => cancel(dialog));
  });

  window.addEventListener('pointerdown', event => {
    reset();
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    const target = surface(event.target);
    if (target && outside(target, event)) press = { target, id: event.pointerId };
  }, true);
  window.addEventListener('pointerup', event => {
    if (press && event.isTrusted && event.isPrimary && event.button === 0
        && event.pointerId === press.id && event.target === press.target && outside(press.target, event)) {
      release = press;
    }
    press = null;
  }, true);
  window.addEventListener('pointercancel', reset, true);
  window.addEventListener('blur', reset);
  window.addEventListener('click', event => {
    const gesture = release;
    reset();
    const target = surface(event.target);
    if (!target) return;
    const valid = gesture?.target === target && event.isTrusted && event.button === 0 && event.detail > 0
      && (!('pointerId' in event) || event.pointerId === gesture.id) && outside(target, event);
    if (target instanceof HTMLDialogElement) {
      event.stopPropagation();
      if (valid) cancel(target);
    } else if (!valid) {
      event.stopPropagation();
    }
  }, true);
}
