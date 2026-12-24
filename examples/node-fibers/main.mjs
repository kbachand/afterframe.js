import {AfterframeRenderer} from '../../src/engine/index.js';
import {createSculpture} from './sculpture.mjs';
import {bindPhaseTouch} from './touch.mjs';

const canvas = document.querySelector('canvas'), notice = document.querySelector('#notice');
const toggle = document.querySelector('#toggle'), seek = document.querySelector('#seek');
const clock = document.querySelector('#clock'), surface = document.querySelector('.phase-touch');
const hour = document.querySelector('#daylight'), angle = document.querySelector('#angle');

function mount() {
  const renderer = new AfterframeRenderer({canvas, alpha: true, antialias: true, limitPixels: true});
  const sculpture = createSculpture();
  const {timeline, fiber, scene, camera} = sculpture;
  const events = new AbortController(), options = {signal: events.signal};
  // Some main-thread-only WebGL implementations lose the presented layer
  // when its backing dimensions change after the first draw. Keep the
  // original buffer there and reframe using the actual displayed bounds.
  const stableSurface = typeof OffscreenCanvas === 'undefined';
  let fitted = false;
  let time = 0, playing = false, request, previous;
  let rippleTime = 0, input, inputPending = false;
  seek.max = timeline.durationMs;
  surface.disabled = toggle.disabled = seek.disabled = hour.disabled = false;
  notice.hidden = true;

  function draw(ms) {
    time = ms;
    fiber.sample(time);
    sculpture.ripples.apply(input, rippleTime, playing);
    inputPending = false;
    renderer.render(scene, camera);
    seek.value = Math.round(time);
    clock.textContent = (time / 1000).toFixed(2);
  }
  // A lighting change keeps the current pose, even while paused.
  function relight() {
    sculpture.daylight.sample(hour.valueAsNumber);
    const altitude = sculpture.sun.position.y;
    angle.value = Math.round(Math.asin(altitude) * 180 / Math.PI) + '°';
    hour.setAttribute('aria-valuetext', angle.value);
    canvas.parentElement.style.setProperty('--altitude', altitude);
  }
  function animate(now) {
    if (previous !== undefined) {
      const elapsed = Math.max(0, now - previous);
      // The playhead can loop or seek. A ripple keeps its own continuous age.
      rippleTime += elapsed;
      draw((time + elapsed) % timeline.durationMs);
    }
    previous = now;
    request = requestAnimationFrame(animate);
  }
  function redraw() {
    request = undefined;
    if (inputPending && !document.hidden && !renderer.lost) draw(time);
  }
  function schedule() {
    cancelAnimationFrame(request);
    request = previous = undefined;
    if (document.hidden || renderer.lost) return;
    if (playing) request = requestAnimationFrame(animate);
    else if (inputPending) request = requestAnimationFrame(redraw);
  }
  const unbind = bindPhaseTouch(surface, value => {
    input = value;
    inputPending = true;
    // Coalesce a drag on a still scene without starting the timeline.
    if (!playing && request === undefined) schedule();
  });
  function play(value) {
    playing = value;
    toggle.textContent = playing ? 'Pause' : 'Play';
    schedule();
  }
  function resize() {
    if (renderer.lost || !canvas.clientWidth || !canvas.clientHeight) return;
    if (!stableSurface || !fitted) {
      renderer.setDrawingBufferSize(canvas.clientWidth, canvas.clientHeight, Math.min(devicePixelRatio, 1.5));
      fitted = true;
    }
    sculpture.frame(stableSurface ? canvas.clientWidth / canvas.clientHeight : canvas.width / canvas.height);
    draw(time);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  toggle.addEventListener('click', () => play(!playing), options);
  seek.addEventListener('input', () => { play(false); draw(seek.valueAsNumber); }, options);
  hour.addEventListener('input', () => { relight(); draw(time); }, options);
  document.addEventListener('visibilitychange', schedule, options);
  canvas.addEventListener('webglcontextlost', () => {
    notice.textContent = 'Waiting for graphics recovery…';
    notice.hidden = false;
    surface.disabled = toggle.disabled = seek.disabled = hour.disabled = true;
    schedule();
  }, options);
  canvas.addEventListener('webglcontextrestored', () => {
    notice.hidden = true;
    surface.disabled = toggle.disabled = seek.disabled = hour.disabled = false;
    resize();
    schedule();
  }, options);
  function dispose() {
    cancelAnimationFrame(request);
    unbind();
    events.abort();
    observer.disconnect();
    sculpture.dispose();
    renderer.dispose();
  }
  addEventListener('pagehide', event => { if (!event.persisted) dispose(); }, options);
  relight();
  resize();
  play(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  return {renderer, sculpture, dispose};
}

export let player;
try {
  player = mount();
} catch (error) {
  notice.hidden = false;
  notice.textContent = 'Could not display the lights. This scene requires WebGL 2.';
  console.error(error);
}
