// Pointer coordinates stay in CSS space until the renderer can project the
// current pose. The browser retains vertical scrolling and pinch-to-zoom.
export function bindPhaseTouch(surface, send) {
  const listeners = new AbortController(), options = {signal:listeners.signal};
  let pointer, startX, startY, lastX, lastY, moving, seq = 0;
  function emit(event, drag) {
    const rect = surface.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    lastX = event.clientX;
    lastY = event.clientY;
    send({x:Math.min(1, Math.max(0, x)), y:Math.min(1, Math.max(0, y)), drag, seq:++seq});
  }
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || pointer !== undefined) return;
    pointer = event.pointerId;
    startX = lastX = event.clientX;
    startY = lastY = event.clientY;
    moving = false;
    surface.setPointerCapture(pointer);
    if (event.pointerType !== 'touch') emit(event, false);
  }, options);
  surface.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    const dx = Math.abs(event.clientX - startX), dy = Math.abs(event.clientY - startY);
    if (!moving && event.pointerType === 'touch' && (dx < 6 || dy > dx)) return;
    if (Math.hypot(event.clientX - lastX, event.clientY - lastY) < 5) return;
    emit(event, moving || event.pointerType !== 'touch');
    moving = true;
  }, options);
  function end(event) {
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    if (event.type === 'pointerup' && event.pointerType === 'touch' && !moving &&
        Math.hypot(event.clientX - startX, event.clientY - startY) < 10) emit(event, false);
  }
  for (const name of ['pointerup','pointercancel','lostpointercapture']) surface.addEventListener(name, end, options);
  // Native buttons synthesize a zero-detail click for keyboard and AT.
  surface.addEventListener('click', event => {
    if (event.detail === 0) send({x:.5, y:.5, drag:false, seq:++seq});
  }, options);
  return () => listeners.abort();
}
