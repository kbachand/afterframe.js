import {AfterframeRenderer} from '../../src/engine/index.js';
import {createSculpture} from './sculpture.mjs';

const canvas = document.querySelector('canvas'), notice = document.querySelector('#notice');
const toggle = document.querySelector('#toggle'), seek = document.querySelector('#seek');
const clock = document.querySelector('#clock');
const hour = document.querySelector('#daylight'), angle = document.querySelector('#angle');

function mount() {
  const renderer = new AfterframeRenderer({canvas, alpha: true, antialias: true, limitPixels: true});
  const sculpture = createSculpture();
  const {timeline, fiber, scene, camera} = sculpture;
  const events = new AbortController(), options = {signal: events.signal};
  let time = 0, playing = false, request, previous;
  seek.max = timeline.durationMs;
  toggle.disabled = seek.disabled = hour.disabled = false;
  notice.hidden = true;

  function draw(ms) {
    time = ms;
    fiber.sample(time);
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
    if (previous !== undefined) draw((time + now - previous) % timeline.durationMs);
    previous = now;
    request = requestAnimationFrame(animate);
  }
  function schedule() {
    cancelAnimationFrame(request);
    previous = undefined;
    if (playing && !document.hidden && !renderer.lost) request = requestAnimationFrame(animate);
  }
  function play(value) {
    playing = value;
    toggle.textContent = playing ? 'Pause' : 'Play';
    schedule();
  }
  function resize() {
    if (renderer.lost || !canvas.clientWidth || !canvas.clientHeight) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    sculpture.frame(canvas.width / canvas.height);
    draw(time);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  toggle.addEventListener('click', () => play(!playing), options);
  seek.addEventListener('input', () => { play(false); draw(seek.valueAsNumber); }, options);
  hour.addEventListener('input', () => { relight(); renderer.render(scene, camera); }, options);
  document.addEventListener('visibilitychange', schedule, options);
  canvas.addEventListener('webglcontextlost', () => {
    notice.textContent = 'Waiting for graphics recovery…';
    notice.hidden = false;
    toggle.disabled = seek.disabled = hour.disabled = true;
    schedule();
  }, options);
  canvas.addEventListener('webglcontextrestored', () => {
    notice.hidden = true;
    toggle.disabled = seek.disabled = hour.disabled = false;
    resize();
    schedule();
  }, options);
  function dispose() {
    cancelAnimationFrame(request);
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
