import {
  AfterframeRenderer, BufferGeometry, DirectionalLight, DoubleSide, Float32BufferAttribute,
  HemisphereLight, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, Scene, SphereGeometry, Vector3, createCarbonFiber, createHeightField,
  createSeriesChart, mountSeriesChart
} from '../../src/engine/index.js';
import {detailPixelRatio} from '../../src/capabilities.mjs';
import {watchDisplayDensity} from '../../src/engine/display_density.js';

const $ = id => document.getElementById(id);
const canvas = document.querySelector('canvas');
const plot = document.querySelector('.plot');
const time = $('time'), hz = $('frequency'), play = $('play');
const scanInterval = 40;
const columns = 201, rows = 121, width = 10, depth = 6.4;
const values = new Float64Array(columns * rows);
const palette = ['#272d80','#3467e3','#079eca','#22dcc2','#a5f899','#fff5ae'];
const bell = (x, center, spread) => Math.exp(-(((x-center)/spread)**2));
const {sin, cos} = Math;
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < columns; c++) {
    const x = c / (columns-1), t = r / (rows-1);
    const low = bell(x, .215 + .048*sin(7*t), .065) * (.24 + .48*bell(t, .68, .21));
    const mid = bell(x, .48 + .065*cos(6*t), .07) * (.18 + .76*bell(t, .34, .19));
    const high = bell(x, .72 + .09*cos(5*t), .046) * (.13 + .66*bell(t, .61, .22));
    const texture = .94 + .045*sin(t*56+2*sin(x*32)) + .02*cos(115*t+x*27);
    const floor = .034 + .022*sin(17*x+18*t)**2 + .014*cos(57*x-28*t)**2;
    const shoulder = .28 * bell(x, .87 - .042*sin(6*t), .06) * bell(t, .24, .24);
    values[r*columns + c] = 100*Math.min(1, floor + texture*(low+mid+high+shoulder));
  }
}
const rowAt = r => values.subarray(r*columns, (r+1)*columns);
const series = createSeriesChart(rowAt(time.valueAsNumber), {domain:[0,100]});
const chart = mountSeriesChart($('chart'), series, {ink:'#76f4d1', markers:false});
const events = new AbortController(), opts = {signal:events.signal};
let scene, field, camera, renderer, quality, pointer, section, observer, cssWidth, cssHeight;
let angle = -.56, row = -1, column = -1, pending = null, running = false, start = 0, lastTime = 0;
const labels = [];
const controls = [$('orbit'), $('reverse'), $('reset')];
function status(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  for (const button of controls) button.disabled = !!message;
  $('backend').textContent = message ? 'Afterframe.js  /  SVG' : 'Afterframe.js  /  WebGL 2 + SVG';
}
function build() {
  renderer = new AfterframeRenderer({canvas, alpha:true, antialias:true, limitPixels:true});
  quality = createCarbonFiber(renderer.gl, {targetMs:scanInterval, minScale:.8, maxScale:1});
  scene = new Scene();
  camera = new OrthographicCamera();
  field = createHeightField({columns, rows, values, width, depth, height:3.7,
    domain:[0,100], colors:palette, gridStep:4});
  const surface = new Mesh(field.geometry, new MeshStandardMaterial({
    vertexColors:true, roughness:.55, metalness:.09, side:DoubleSide,
    polygonOffset:true, polygonOffsetFactor:1, polygonOffsetUnits:1
  }));
  const grid = new Line(field.grid, new LineBasicMaterial({
    color:0xbcefff, transparent:true, opacity:.26, depthWrite:false
  }));
  const key = new DirectionalLight(0xebfbff, 2.15);
  key.position.set(-4, 8, 3);
  const rim = new DirectionalLight(0x90cbff, 1.45);
  rim.position.set(1, 4, -5);
  scene.add(surface, grid, key, rim, new HemisphereLight(0xd8eeff, 0x385290, 1.24));
  // The high-contrast slice follows the exact row used by the SVG. This line
  // is intentionally visible through the surface, even on a rear ridge.
  section = new Line(new BufferGeometry().setAttribute('position',
    new Float32BufferAttribute(new Float32Array(columns*3), 3)),
  new LineBasicMaterial({color:0xfffbc2, transparent:true, depthTest:false, depthWrite:false}));
  section.frustumCulled = false;
  section.renderOrder = 2;
  pointer = new Mesh(new SphereGeometry(.095, 20, 12), new MeshBasicMaterial({
    color:0xffffdf, transparent:true, depthTest:false, depthWrite:false
  }));
  pointer.renderOrder = 3;
  scene.add(section, pointer);
  const label = (text,x,z,small) => {
    const el = document.createElement('span');
    el.textContent = text;
    document.querySelector('.labels').append(el);
    labels.push({el, position:new Vector3(x, 0, z), small});
  };
  for (let i = 0; i <= 4; i++) label(i === 4 ? '1 kHz' : i*250 + ' Hz', (i/4-.5)*width, depth/2+.46, i%2);
  for (let i = 0; i < 4; i++) label((i*15)+' s', -width/2-.5, (i/4-.5)*depth, i%2);
  status();
}
function frame() {
  if (!renderer || renderer.lost || !cssHeight || !cssWidth) return;
  const aspect = cssWidth / cssHeight;
  const extentX = Math.abs(cos(angle))*width + Math.abs(sin(angle))*depth;
  const extentZ = Math.abs(cos(angle))*depth + Math.abs(sin(angle))*width;
  const half = Math.max((extentX+1.95)/aspect, extentZ*.44 + 3.2) / 2;
  Object.assign(camera,{left:-half*aspect, right:half*aspect, top:half, bottom:-half});
  camera.position.set(14*sin(angle), 8.45, 14*cos(angle));
  camera.lookAt(0, 1.21, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const v = new Vector3();
  for (const {el,position,small} of labels) {
    v.copy(position).project(camera);
    el.hidden = (small && cssWidth < 550) || angle > -.21 && position.x < -width/2;
    el.style.left = (v.x + 1)*50 + '%';
    el.style.top = (1 - v.y)*50 + '%';
  }
}
function sample(nextRow, nextColumn) {
  if (row !== nextRow) {
    row = nextRow;
    if (series.replace(rowAt(row))) chart.draw();
    if (field) {
      const attr = section.geometry.attributes.position;
      const v = new Vector3();
      for (let i = 0; i < columns; i++) {
        field.point(i, row, v);
        attr.setXYZ(i, v.x, v.y+.015, v.z);
      }
      attr.needsUpdate = true;
    }
    $('seconds').value = (row / 2).toFixed(1) + ' s';
    time.style.setProperty('--at', 100 * row / (rows-1) + '%');
    time.setAttribute('aria-valuetext', $('seconds').value);
  }
  column = nextColumn;
  const {value, position} = series.read(column);
  $('strength').value = value.toFixed(1);
  $('hz').value = column*5 + ' Hz';
  hz.style.setProperty('--at', 100 * column / (columns-1) + '%');
  hz.setAttribute('aria-valuetext', $('hz').value);
  $('cursor').style.left = position[0]*100 + '%';
  $('cursor').style.setProperty('--y', position[1]*100 + '%');
  if (field) field.point(column, row, pointer.position);
}
function tick(now) {
  pending = null;
  if (document.hidden || !visible) return;
  if (running) {
    if (!start) start = now - time.valueAsNumber * scanInterval;
    time.value = Math.floor((now-start)/scanInterval) % rows;
  }
  const changed = row !== time.valueAsNumber || column !== hz.valueAsNumber;
  if (changed) sample(time.valueAsNumber, hz.valueAsNumber);
  if (renderer && !renderer.lost && cssWidth && cssHeight && (changed || redraw)) {
    const timed = running && quality.begin(now);
    try {
      const dpr = detailPixelRatio(renderer.profile, cssWidth, cssHeight, window.devicePixelRatio || 1);
      const ratio = dpr * (running ? quality.values[0] : 1);
      if (cssWidth !== renderer.width || cssHeight !== renderer.height || ratio !== renderer.getPixelRatio()) {
        renderer.setDrawingBufferSize(cssWidth, cssHeight, ratio);
      }
      if (redraw) frame();
      renderer.render(scene, camera);
      redraw = false;
    } finally { if (timed) quality.end(); }
  }
  // The scan advances through 25 distinct rows per second. Do not spin at the
  // display rate or keep submitting identical frames between samples.
  if (running) {
    clearTimeout(lastTime);
    lastTime = setTimeout(() => schedule(), Math.max(1, scanInterval - ((now-start) % scanInterval) - 5));
  }
}
let redraw = true, visible = !window.IntersectionObserver;
function schedule(repaint = false) {
  redraw ||= repaint;
  if (!document.hidden && visible && pending === null) pending = requestAnimationFrame(tick);
}
function resume() {
  start = 0;
  clearTimeout(lastTime);
  if (pending !== null) cancelAnimationFrame(pending);
  pending = null;
  quality?.reset();
  schedule(true);
}
function pause() {
  running = false;
  play.textContent = 'Play scan';
  resume();
}
try {
  build();
} catch (error) {
  if (renderer) throw error;
  status('The 3D view needs WebGL 2. Explore the same measurements in the cross section.');
}
const workspace = document.querySelector('.workspace');
observer = new ResizeObserver(() => {
  cssWidth = canvas.clientWidth;
  cssHeight = canvas.clientHeight;
  schedule(true);
});
observer.observe(canvas);
const stopDensity = watchDisplayDensity(() => schedule(true));
const visibility = window.IntersectionObserver && new IntersectionObserver(entries => {
  visible = entries[0].isIntersecting;
  resume();
});
visibility?.observe(workspace);
document.addEventListener('visibilitychange', resume, opts);
canvas.addEventListener('webglcontextlost', () => {
  pause(); quality?.dispose(); quality = null;
  status('Waiting for the graphics context to recover…');
}, opts);
canvas.addEventListener('webglcontextrestored', () => {
  quality = createCarbonFiber(renderer.gl, {targetMs:scanInterval, minScale:.8, maxScale:1});
  status(); schedule(true);
}, opts);
play.disabled = false;
play.addEventListener('click', () => {
  if (running) pause();
  else { running = true; play.textContent = 'Pause scan'; resume(); }
}, opts);
time.addEventListener('input', pause, opts);
hz.addEventListener('input', () => schedule(), opts);
function point(event) {
  if (event.pointerType === 'touch' && event.type === 'pointermove' && !event.buttons) return;
  const bounds = plot.getBoundingClientRect();
  hz.value = Math.round((columns - 1) * (event.clientX - bounds.left) / bounds.width);
  schedule();
}
plot.addEventListener('pointerdown', point, opts);
plot.addEventListener('pointermove', point, opts);
function turn(v) {
  angle = Math.min(.96, Math.max(-1.13, v));
  schedule(true);
}
$('orbit').addEventListener('click', () => turn(angle - .22), opts);
$('reverse').addEventListener('click', () => turn(angle + .22), opts);
$('reset').addEventListener('click', () => turn(-.56), opts);
let anchor;
canvas.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  anchor = {x:e.clientX, angle};
}, opts);
canvas.addEventListener('lostpointercapture', () => { anchor = null; }, opts);
canvas.addEventListener('pointermove', e => {
  if (anchor && e.isPrimary) turn(anchor.angle + (anchor.x - e.clientX)*3 / cssWidth);
}, opts);
window.addEventListener('pagehide', event => {
  clearTimeout(lastTime);
  if (pending !== null) cancelAnimationFrame(pending);
  pending = null;
  if (event.persisted) return;
  observer.disconnect();
  stopDensity();
  visibility?.disconnect();
  events.abort();
  chart.dispose(); series.dispose();
  quality?.dispose();
  if (scene) {
    for (const item of scene.children) {
      item.material?.dispose();
      if (item === section || item === pointer) item.geometry.dispose();
    }
    field.dispose();
    renderer.dispose();
  }
}, opts);
window.addEventListener('pageshow', event => { if (event.persisted) resume(); }, opts);
schedule(true);
