import {detailPixelRatio} from '../../src/capabilities.mjs';
import {AfterframeRenderer, createSurfaceInput, createCarbonFiber} from '../../src/engine/index.js';
import {createSculpture} from './sculpture.mjs';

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
  const carbon = createCarbonFiber(renderer.gl, {minScale:.75, maxScale:1});
  let fitted = false, width, height, density, scale;
  function fit(next) {
    renderer.setDrawingBufferSize(width, height, density * next);
    scale = next;
    fitted = true;
    sculpture.frame(canvas.width / canvas.height);
  }
  let time = 0, playing = false, request, previous;
  let rippleTime = 0, inputPending = false;
  seek.max = timeline.durationMs;
  surface.disabled = toggle.disabled = seek.disabled = hour.disabled = false;
  notice.hidden = true;

  function draw(ms) {
    time = ms;
    fiber.sample(time);
    sculpture.ripples.apply(touch.read(), rippleTime, playing);
    inputPending = false;
    const next = playing && !stableSurface ? carbon.monitor.scale : 1;
    if (fitted && next !== scale) fit(next);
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
      const measuring = carbon.begin(now);
      try { draw((time + elapsed) % timeline.durationMs); }
      finally { if (measuring) carbon.end(); }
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
    carbon.reset();
    if (document.hidden || renderer.lost) return;
    if (playing) request = requestAnimationFrame(animate);
    else if (inputPending) request = requestAnimationFrame(redraw);
  }
  const touch = createSurfaceInput(surface, () => {
    inputPending = true;
    // Coalesce a drag on a still scene without starting the timeline.
    if (!playing && request === undefined) schedule();
  }, {spacing:5});
  function play(value) {
    playing = value;
    toggle.textContent = playing ? 'Pause' : 'Play';
    schedule();
    if (!playing && fitted && scale !== 1 && !renderer.lost) draw(time);
  }
  function resize() {
    if (renderer.lost || !canvas.clientWidth || !canvas.clientHeight) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!stableSurface || !fitted) {
      density = detailPixelRatio(renderer.profile, width, height, devicePixelRatio || 1);
      fit(playing && !stableSurface ? carbon.monitor.scale : 1);
    }
    if (stableSurface) sculpture.frame(width / height);
    draw(time);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  toggle.addEventListener('click', () => play(!playing), options);
  seek.addEventListener('input', () => { play(false); draw(seek.valueAsNumber); }, options);
  hour.addEventListener('input', () => { relight(); draw(time); }, options);
  document.addEventListener('visibilitychange', schedule, options);
  canvas.addEventListener('webglcontextlost', () => {
    fitted = false;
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
    touch.dispose();
    events.abort();
    observer.disconnect();
    carbon.dispose();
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
