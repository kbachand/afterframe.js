import { compileTimeline } from '../../src/compiler.mjs';
import { createSceneRenderer } from '../../src/scene-renderer.mjs';
import { inspectCapabilities, fitDrawingBuffer } from '../../src/capabilities.mjs';

const canvas = document.querySelector('canvas');
const play = document.querySelector('button');
const seek = document.querySelector('input');
const output = document.querySelector('output');
const status = document.querySelector('[role=status]');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

async function start() {
  const [scene, shader] = await Promise.all([fetch('./orbit.scene'), fetch('./planet.frag')]);
  if (!scene.ok || !shader.ok) throw new Error('Scene or shader unavailable');
  let playing = !reduced.matches, elapsed = 0, last = null, raf;
  let profile;
  const renderer = createSceneRenderer(canvas, {
    program: compileTimeline(await scene.text(), { filename: 'orbit.scene' }),
    fragment: await shader.text(),
    onState(state, error) {
      if (state === 'ready') profile = inspectCapabilities(canvas.getContext('webgl2'));
      if (error) console.error(error);
      canvas.dataset.state = state;
      status.textContent = { ready: 'WebGL 2', lost: 'Restoring graphics…', unavailable: 'WebGL 2 required',
        error: 'Cannot draw scene' }[state] ?? state;
      play.disabled = seek.disabled = state !== 'ready';
    },
    invalidate: request
  });
  if (renderer.state !== 'ready') return;
  seek.max = renderer.durationMs;
  function request() {
    if (raf == null && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    raf = null;
    const interval = playing && last !== null ? now - last : 0;
    last = now;
    if (playing) elapsed = (elapsed + interval) % renderer.durationMs;
    if (!renderer.draw(elapsed, interval)) return;
    play.textContent = playing ? 'Pause' : 'Play';
    seek.value = elapsed;
    output.value = (elapsed / 1000).toFixed(1) + ' s';
    status.textContent = renderer.width + ' × ' + renderer.height;
    if (playing) request();
  }
  function sync() { last = null; request(); }
  const observer = new ResizeObserver(() => {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    const { width, height } = fitDrawingBuffer(profile, canvas.clientWidth, canvas.clientHeight, Math.min(devicePixelRatio, 2));
    renderer.resize(width, height);
    sync();
  });
  observer.observe(canvas);
  play.onclick = () => { playing = !playing; sync(); };
  seek.oninput = () => { playing = false; elapsed = seek.valueAsNumber; sync(); };
  reduced.onchange = () => { if (reduced.matches) { playing = false; sync(); } };
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    observer.disconnect();
    cancelAnimationFrame(raf);
    renderer.dispose();
  });
}
start().catch(error => { status.textContent = 'Unable to load scene'; console.error(error); });
