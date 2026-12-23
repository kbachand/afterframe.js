import {AfterframeRenderer} from '../../src/engine/index.js';
import {createCity} from './city.js';

const canvas = document.querySelector('canvas');
const byId = id => document.getElementById(id);
const format = value => value.toLocaleString('en-US');

export function mountCity() {
  const renderer = new AfterframeRenderer({canvas, alpha:true, limitPixels: true, antialias: false});
  const city = createCity();
  const gl = renderer.getContext();
  const listeners = new AbortController();
  const options = {signal: listeners.signal};
  const query = new URLSearchParams(location.search);
  const initial = query.get('view');
  let mode = 'cells', view = ['crossing', 'wide'].includes(initial) ? initial : 'harbor', baseline;
  document.body.classList.toggle('still', query.has('still'));

  function draw(path) {
    return city.draw(renderer, path);
  }

  function refresh() {
    if (renderer.lost) return;
    city.frame(view, gl.drawingBufferWidth / gl.drawingBufferHeight);
    if (document.body.classList.contains('still')) {
      draw(mode);
      return;
    }
    baseline ??= draw('batch');
    const current = draw(mode);
    byId('calls').textContent = format(current.calls);
    byId('triangles').textContent = format(current.triangles);
    byId('skipped').textContent = (100 * (1 - current.triangles / baseline.triangles)).toFixed(1) + '%';
    byId('caption').textContent = format(city.buildings) + ' buildings · ' +
      format(baseline.triangles) + ' triangles in full batches';
    byId('result').textContent = 'Compare all three render paths';
    for (const button of document.querySelectorAll('[data-mode], [data-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view || button.dataset.mode === mode));
    }
  }

  // Pixel readback blocks the GPU. Only perform it on explicit request.
  function compare() {
    if (renderer.lost) return;
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    const capture = path => {
      const stats = draw(path);
      const bytes = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return {...stats, pixels: new Uint32Array(bytes.buffer)};
    };
    // Capture the selected method last so it stays on screen without a
    // fourth render. Count each differing pixel once across all methods.
    const images = {};
    for (const path of ['batch', 'cells', 'packed']) if (path !== mode) images[path] = capture(path);
    images[mode] = capture(mode);
    const {batch: a, cells: b, packed} = images;
    let changed = 0, packedChanged = 0;
    for (let i = 0; i < a.pixels.length; i++) {
      const different = b.pixels[i] !== packed.pixels[i];
      if (different) packedChanged++;
      if (different || a.pixels[i] !== b.pixels[i]) changed++;
    }
    const error = gl.getError();
    byId('result').textContent = error ? 'WebGL error ' + error :
      format(changed) + ' of ' + format(width * height) + ' pixels differ';
    return {a, b, packed, width, height, changed, packedChanged, error};
  }

  for (const button of document.querySelectorAll('[data-mode], [data-view]')) {
    button.addEventListener('click', () => {
      mode = button.dataset.mode ?? mode;
      if (button.dataset.view) {
        view = button.dataset.view;
        baseline = null;
      }
      refresh();
    }, options);
  }
  byId('compare').addEventListener('click', compare, options);
  const resize = () => {
    if (renderer.lost || !canvas.clientWidth || !canvas.clientHeight) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    baseline = null;
    refresh();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener('webglcontextlost', () => {
    byId('caption').textContent = 'Waiting for graphics recovery…';
  }, options);
  canvas.addEventListener('webglcontextrestored', resize, options);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    observer.disconnect();
    listeners.abort();
    city.dispose();
    renderer.dispose();
  }, options);
  resize();
  return {renderer, city, compare};
}

try {
  mountCity();
} catch (error) {
  byId('caption').textContent = 'Could not display this scene. WebGL 2 is required.';
  console.error(error);
}
