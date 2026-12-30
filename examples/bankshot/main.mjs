import {AfterframeRenderer, createSurfaceInput} from '../../src/engine/index.js';
import {createFixedStepClock} from '../../src/fixed-step.mjs';
import {createFrameScheduler} from '../../src/scheduler.mjs';
import {createRound} from './round.mjs';
import {createTable} from './table.mjs';

const canvas = document.querySelector('canvas'), toggle = document.querySelector('button');
const status = document.querySelector('[role=status]'), score = document.querySelector('output');

function mount() {
  const renderer = new AfterframeRenderer({canvas, alpha: true, antialias: true, limitPixels: true});
  const table = createTable();
  const clock = createFixedStepClock({hz: 120, maxSteps: 8});
  const events = new AbortController(), options = {signal: events.signal};
  const scheduler = createFrameScheduler({requestFrame: requestAnimationFrame, cancelFrame: cancelAnimationFrame,
    draw, shouldContinue: () => playing});
  const input = createSurfaceInput(canvas, () => {});
  let round = createRound(), playing = false, sample;
  let left = false, right = false, message = 'Light all five targets in one rally.';

  function draw(now) {
    const {step, state} = round;
    const pointer = input.read();
    if (pointer && pointer !== sample) {
      sample = pointer;
      state.target = (pointer.x * 2 - 1) * table.camera.right;
    }
    if (playing) {
      state.direction = Number(right) - Number(left);
      const count = clock.advance(now);
      for (let i = 0; i < count; i++) step(clock.stepSeconds);
      if (state.finished) pause(state.lit === 31 ? 'All five lit!' : 'Ball out. Try again.');
      if (Number(score.value) !== state.returns) score.value = String(state.returns).padStart(2, '0');
    }
    table.pose(state, state.finished ? 1 : clock.alpha);
    renderer.render(table.scene, table.camera);
  }
  function pause(text = 'Paused') {
    playing = left = right = false;
    clock.pause();
    status.textContent = message = text;
    toggle.textContent = round.state.finished ? 'Play again' : 'Resume';
  }
  toggle.addEventListener('click', () => {
    if (playing) return pause();
    if (round.state.finished) {
      clock.reset();
      round = createRound();
    }
    playing = true;
    toggle.textContent = 'Pause';
    status.textContent = 'Aim with the edges of the paddle.';
    clock.resume();
    scheduler.invalidate();
  }, options);
  function steer(event) {
    if (!playing || (event.type === 'keydown' && (event.altKey || event.metaKey || event.ctrlKey))) return;
    if (event.key === 'ArrowLeft') left = event.type === 'keydown';
    else if (event.key === 'ArrowRight') right = event.type === 'keydown';
    else return;
    event.preventDefault();
  }
  addEventListener('keydown', steer, options);
  addEventListener('keyup', steer, options);
  addEventListener('blur', () => { if (playing) pause(); }, options);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || renderer.lost || document.hidden) return;
    renderer.setDrawingBufferSize(w, h, Math.min(devicePixelRatio, renderer.profile.compact ? 1 : 2));
    table.frame(w / h);
    scheduler.invalidate();
  }
  function sync() {
    toggle.disabled = !!renderer.lost;
    if (document.hidden || renderer.lost) {
      if (playing) pause();
      if (renderer.lost) status.textContent = 'Waiting for graphics recovery…';
      scheduler.suspend();
    } else {
      status.textContent = message;
      scheduler.resume();
      resize();
    }
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  document.addEventListener('visibilitychange', sync, options);
  canvas.addEventListener('webglcontextlost', sync, options);
  canvas.addEventListener('webglcontextrestored', sync, options);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    observer.disconnect();
    events.abort();
    scheduler.dispose();
    input.dispose();
    table.dispose();
    renderer.dispose();
  }, options);
  sync();
}

try {
  mount();
} catch (error) {
  status.textContent = 'This game needs WebGL 2.';
  console.error(error);
}
