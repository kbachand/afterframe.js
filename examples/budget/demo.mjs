import { loadTimeline } from '../../src/animation.mjs';
import { compileTimeline } from '../../src/compiler.mjs';
import { createFrameBudget } from '../../src/frame-budget.mjs';

const $ = selector => document.querySelector(selector);
const canvas = $('canvas');
const context = canvas.getContext('2d', { alpha: false });
const slider = $('#time');
const play = $('#play');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const tau = Math.PI * 2;

// The same continuous curves are sampled at every resolution. Only the
// drawing buffer changes, leaving layout, time and the controls alone.
function draw({ phase, twist, spread }) {
  const { width, height } = canvas;
  const angle = phase * tau;
  context.globalCompositeOperation = 'source-over';
  context.fillStyle = '#070811';
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'lighter';
  context.lineWidth = Math.max(.65, height / 460);
  for (let i = 0; i < 76; i++) {
    const lane = i / 75 - .5;
    const tint = 245 + 165 * lane;
    context.strokeStyle = 'hsla(' + tint + ',94%,65%,.62)';
    context.beginPath();
    for (let j = 0; j <= 160; j++) {
      const t = j / 160;
      const x = t * width;
      const envelope = Math.sin(t * Math.PI);
      const bend = Math.sin(t * tau * 1.5 + angle) * .17;
      const wave = Math.sin(t * tau * 1.9 - angle + lane * (1.8 + twist * 3.9));
      const y = .53 + (bend + wave * .245 + lane * .08) * spread * (.32 + .68 * envelope);
      context.lineTo(x, y * height);
    }
    context.stroke();
  }
}

function start(timeline) {
  const budget = createFrameBudget(timeline.budget);
  const scaleLabel = $('#scale'), bufferLabel = $('#buffer'), positionLabel = $('#position');
  const { frame_ms: target, min_scale: floor } = timeline.budget;
  const values = {};
  const duration = timeline.durationMs;
  const intervals = { slow: 40, fast: 16 };
  let mode = 'live';
  let playing = !motion.matches;
  let elapsed = 0, last = null, carry = 0, request = null;
  let baseWidth, baseHeight;
  let meterTime = 0, count = 0;
  slider.max = duration;
  $('#policy').textContent = target + ' ms target · ' + Math.round(floor * 100) + '% floor';
  play.disabled = slider.disabled = $('fieldset').disabled = false;

  function render() {
    const width = Math.round(baseWidth * budget.scale), height = Math.round(baseHeight * budget.scale);
    if (width !== canvas.width || height !== canvas.height || !bufferLabel.dataset.ready) {
      canvas.width = width;
      canvas.height = height;
      bufferLabel.dataset.ready = 'true';
      bufferLabel.textContent = width + ' × ' + height;
    }
    const scale = Math.round(budget.scale * 100) + '%';
    if (scaleLabel.textContent !== scale) scaleLabel.textContent = scale;
    const time = (elapsed / 1000).toFixed(1) + ' s';
    if (slider.getAttribute('aria-valuetext') !== time) {
      slider.value = elapsed;
      slider.setAttribute('aria-valuetext', time);
      positionLabel.textContent = time + ' / ' + (duration / 1000) + ' s';
    }
    draw(timeline.sample(elapsed, values));
  }

  function tick(now) {
    const dt = last === null ? 0 : now - last;
    last = now;
    elapsed = (elapsed + dt) % duration;
    if (mode === 'live') {
      budget.sample(dt);
      if (dt > 0 && dt < 250) {
        meterTime += dt;
        count++;
        if (meterTime >= 300) {
          $('#interval').textContent = (meterTime / count).toFixed(1) + ' ms';
          count = meterTime = 0;
        }
      }
    } else {
      // Feed virtual frame intervals in real time without stalling the page.
      carry += Math.min(dt, 250);
      while (carry >= intervals[mode]) {
        budget.sample(intervals[mode]);
        carry -= intervals[mode];
      }
    }
    render();
    request = requestAnimationFrame(tick);
  }

  function sync() {
    cancelAnimationFrame(request);
    last = null;
    count = meterTime = carry = 0;
    if (!playing || document.hidden) budget.reset();
    play.textContent = playing ? 'Pause' : 'Play';
    $('#interval').textContent = playing && mode !== 'live' ? intervals[mode] + ' ms' : '—';
    $('#hint').textContent = mode === 'live'
      ? 'Live uses the elapsed time between frames. Slow and Fast supply simulated intervals.'
      : 'Simulated input at ' + intervals[mode] + ' ms per frame. ' +
        (playing ? 'The animation clock continues at normal speed.' : 'Press Play to run the simulation.');
    render();
    if (playing && !document.hidden) request = requestAnimationFrame(tick);
  }

  function resize() {
    const ratio = Math.min(devicePixelRatio, 2);
    baseWidth = Math.max(1, Math.round(canvas.clientWidth * ratio));
    baseHeight = Math.max(1, Math.round(canvas.clientHeight * ratio));
    render();
  }
  play.onclick = () => { playing = !playing; sync(); };
  slider.oninput = () => { playing = false; elapsed = slider.valueAsNumber; sync(); };
  $('fieldset').onchange = event => { mode = event.target.value; sync(); };
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener('change', () => { if (motion.matches) { playing = false; sync(); } });
  new ResizeObserver(resize).observe(canvas);
  resize();
  sync();
}

try {
  const response = await fetch('./signal.scene');
  if (!response.ok) throw new Error('Timeline request failed: ' + response.status);
  const program = compileTimeline(await response.text(), { filename: 'signal.scene' });
  start(loadTimeline(program));
} catch (error) {
  $('#hint').textContent = 'Unable to load the preview. Check signal.scene and reload.';
  console.error(error);
}
