// Collect client coordinates without forcing layout in the event handler.
// The host's existing draw or worker handoff consumes at most one sample.
// A new sample is immutable from the perspective of earlier frame readers.
export function createSurfaceInput(element, wake, {spacing = 0, touchSlop = 6} = {}) {
  if (!element?.addEventListener || !element.getBoundingClientRect || typeof wake !== 'function' ||
      !Number.isFinite(spacing) || spacing < 0 || !Number.isFinite(touchSlop) || touchSlop < 0) {
    throw new TypeError('Expected a surface, wake callback and nonnegative input distances');
  }
  const controller = new AbortController();
  const options = {signal: controller.signal, passive: true};
  let pointer, startX, startY, lastX, lastY, moving, pending = false, keyboard, drag;
  let sequence = 0, sample;
  function put(x, y, isDrag, key = false) {
    lastX = x;
    lastY = y;
    keyboard = key;
    // Preserve the start of a gesture even if it moves before the draw.
    drag = isDrag && (!pending || drag);
    if (pending) return;
    pending = true;
    wake();
  }
  function read() {
    if (!pending) return sample;
    pending = false;
    let x = .5, y = .5;
    if (!keyboard) {
      const box = element.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) return sample;
      x = Math.min(1, Math.max(0, (lastX - box.left) / box.width));
      y = Math.min(1, Math.max(0, (lastY - box.top) / box.height));
    }
    sample = {x, y, drag, seq: ++sequence};
    return sample;
  }
  element.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || pointer !== undefined) return;
    pointer = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    moving = false;
    element.setPointerCapture?.(pointer);
    if (event.pointerType !== 'touch') put(startX, startY, false);
  }, options);
  element.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    const x = event.clientX, y = event.clientY;
    const firstTouch = !moving && event.pointerType === 'touch';
    if (firstTouch && (Math.abs(x-startX) < touchSlop || Math.abs(y-startY) > Math.abs(x-startX))) return;
    const dx = x-(firstTouch ? startX : lastX), dy = y-(firstTouch ? startY : lastY);
    if (dx*dx+dy*dy < spacing*spacing) return;
    put(x, y, !firstTouch);
    moving = true;
  }, options);
  function end(event) {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    if (event.type === 'pointerup' && event.pointerType === 'touch' && !moving &&
        Math.hypot(event.clientX-startX, event.clientY-startY) < 10) {
      put(event.clientX, event.clientY, false);
    }
  }
  for (const name of ['pointerup','pointercancel','lostpointercapture']) element.addEventListener(name, end, options);
  // Native button activation by keyboard or assistive technology.
  element.addEventListener('click', event => {
    if (event.detail === 0) put(0, 0, false, true);
  }, options);
  function dispose() {
    controller.abort();
    if (pointer !== undefined && element.hasPointerCapture?.(pointer)) element.releasePointerCapture(pointer);
    pointer = sample = undefined;
    pending = false;
  }
  return {read, dispose};
}
