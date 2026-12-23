// Animated transparent layers. Mesh origins determine the far-to-near sort.
// Instance order within one layer is authored and stays stable.
const vertex = `
varying vec3 vTint;
void main() {
  float t = 40.0 * instanceMatrix[3].z;
  vTint = vec3(0.88 - 0.6 * t, 0.2 + t * 0.6, 0.32 + t * 0.6);
  gl_Position = projectionMatrix * (modelViewMatrix * (instanceMatrix * vec4(position, 1.)));
}`;
const fragment = `
varying vec3 vTint;
uniform float opacity;
void main() { gl_FragColor = vec4(vTint, opacity); }`;
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

async function prepare(name, gl, {width, height, layers, copies}) {
  const three = name === 'three';
  const M = await import(three ? '/ref/three.module.js' : '/src/engine/index.js');
  const Renderer = three ? M.WebGLRenderer : M.AfterframeRenderer;
  const renderer = new Renderer({canvas: gl.canvas, context: gl, antialias: false, alpha: false});
  renderer.setSize(width, height, false);
  const scene = new M.Scene(), camera = new M.OrthographicCamera(-8, 8, 4.5, -4.5, 1, 65);
  camera.position.z = 17;
  const geometry = new M.BufferGeometry();
  geometry.setAttribute('position', new M.BufferAttribute(new Float32Array([
    -.5,-.5,0, .5,-.5,0, .5,.5,0, -.5,.5,0
  ]), 3));
  geometry.setIndex(new M.BufferAttribute(new Uint16Array([0,1,2,0,2,3]), 1));
  const material = new M.MeshStandardMaterial({transparent: true, opacity: .39, depthWrite: false, toneMapped: false});
  material.onBeforeCompile = shader => {
    shader.vertexShader = vertex;
    shader.fragmentShader = fragment;
  };
  const objects = Array.from({length: layers}, () => {
    const o = new M.InstancedMesh(geometry, material, copies);
    // Both sort keys use the layer origin, independently of local motion.
    o.boundingSphere = new M.Sphere(new M.Vector3(), 12);
    o.frustumCulled = false;
    o.instanceMatrix.setUsage(M.DynamicDrawUsage);
    scene.add(o);
    return o;
  });
  const grouped = name === 'grouped';
  const handle = grouped && renderer.batchInstances(objects, {shaderCompatible: true});
  if (grouped && !handle) throw Error('Instance registration rejected');
  function pose(step, reverse = false) {
    for (let i = 0; i < layers; i++) {
      const object = objects[i], data = object.instanceMatrix.array;
      const rank = (29 * i + Math.floor(step / 9)) % layers;
      object.renderOrder = reverse ? -rank : 0;
      object.position.set(.34 * Math.sin(.03 * step + i), .16 * Math.cos(.07 * step + i), (rank - layers / 2) * .05);
      for (let j = 0; j < copies; j++) {
        const k = j * 16, phase = .041 * step + .19 * i + 2.1 * j;
        const a = .9 * Math.sin(phase), c = Math.cos(a), s = Math.sin(a);
        data[k] = c * .47;
        data[k + 1] = s * .47;
        data[k + 4] = -s * .29;
        data[k + 5] = c * .29;
        data[k + 12] = ((i * 17 + 53 * j) % 233) / 16 - 7.25 + .26 * Math.sin(phase);
        data[k + 13] = ((i * 71 + 37 * j) % 199) / 25 - 3.96 + .15 * Math.cos(phase);
        data[k + 14] = ((i * 41) % layers) / (40 * layers);
      }
    }
  }
  function draw() {
    for (let i = 0; i < objects.length; i++) objects[i].instanceMatrix.needsUpdate = true;
    renderer.render(scene, camera);
  }
  function dispose() {
    if (handle) handle.dispose();
    for (const o of objects) o.dispose();
    material.dispose();
    geometry.dispose();
    renderer.dispose();
  }
  return {pose, draw, dispose};
}

async function validate(engine, name, gl, options, step, reverse = false) {
  const {layers, copies, width, height} = options;
  const group = name === 'grouped' ? 16 : 1;
  const originals = new Map();
  let calls = 0, triangles = 0, bytes = 0;
  const watch = (key, check) => {
    const original = gl[key];
    originals.set(key, original);
    gl[key] = function(...args) { check(...args); return original.apply(this, args); };
  };
  for (const key of ['drawArrays', 'drawArraysInstanced', 'drawElements']) {
    watch(key, () => { throw Error('Unexpected draw command ' + key); });
  }
  watch('drawElementsInstanced', (mode, indices, type, offset, instances) => {
    if (mode !== gl.TRIANGLES || indices !== 6 || type !== gl.UNSIGNED_SHORT || offset || instances !== copies * group ||
        !gl.isEnabled(gl.BLEND) || gl.getParameter(gl.BLEND_SRC_RGB) !== gl.SRC_ALPHA ||
        gl.getParameter(gl.BLEND_DST_RGB) !== gl.ONE_MINUS_SRC_ALPHA || gl.getParameter(gl.BLEND_EQUATION_RGB) !== gl.FUNC_ADD ||
        !gl.isEnabled(gl.DEPTH_TEST) || gl.getParameter(gl.DEPTH_WRITEMASK) || gl.getParameter(gl.DEPTH_FUNC) !== gl.LEQUAL ||
        !gl.isEnabled(gl.CULL_FACE) || gl.getParameter(gl.CULL_FACE_MODE) !== gl.BACK || gl.getParameter(gl.FRONT_FACE) !== gl.CCW) {
      throw Error('Incorrect geometry or raster state in ' + name);
    }
    calls++;
    triangles += instances * indices / 3;
  });
  watch('bufferData', (_, data) => { bytes += data.byteLength ?? data; });
  watch('bufferSubData', (_, offset, data, start = 0, count = 0) => {
    bytes += (count || data.length - start) * data.BYTES_PER_ELEMENT;
  });
  try { engine.pose(step, reverse); engine.draw(); } finally {
    for (const [key, fn] of originals) gl[key] = fn;
  }
  if (calls !== layers / group || triangles !== 2 * layers * copies || bytes !== layers * copies * 64) {
    throw Error('Unexpected draw or upload ' + JSON.stringify({name, calls, triangles, bytes}));
  }
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let covered = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] || pixels[i + 1] || pixels[i + 2]) covered++;
  if (covered < width * height / 3 || gl.getError() !== gl.NO_ERROR) throw Error('Missing image or GPU error');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels));
  const hash = Array.from(digest, v => v.toString(16).padStart(2, '0')).join('');
  return {step, reverse, calls, triangles, bytes, covered, hash};
}

async function gpuTimes(gl, engine, n) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = [], ms = [];
  let disjoint = 0;
  if (ext) for (let i = 0; i < n + 30 && (i < n || pending.length); i++) {
    await frame();
    if (i < n) {
      engine.pose(i);
      const q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      engine.draw();
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(q);
    }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      disjoint++;
      for (const q of pending.splice(0)) gl.deleteQuery(q);
    }
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = pending.shift();
      ms.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  }
  for (const q of pending) gl.deleteQuery(q);
  return {supported: Boolean(ext), disjoint, dropped: n - ms.length, ms};
}

export async function run(name, options) {
  const {width, height, warmup, frames, queries} = options;
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const gl = canvas.getContext('webgl2', {alpha: false, antialias: false, depth: true, stencil: false, premultipliedAlpha: false});
  if (!gl || !crossOriginIsolated) throw Error('An isolated WebGL 2 context is required');
  const device = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = gl.getParameter(device?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  const engine = await prepare(name, gl, options);
  try {
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height || gl.getParameter(gl.SAMPLES) || devicePixelRatio !== 1) {
      throw Error('Unexpected framebuffer');
    }
    for (let i = 0; i < 3; i++) { await frame(); engine.pose(i); engine.draw(); }
    const check = [];
    for (const [i, reverse] of [[0, false], [37, false], [37, true]]) check.push(await validate(engine, name, gl, options, i, reverse));
    if (new Set(check.map(p => p.hash)).size !== 3) throw Error('Motion or transparent order was visually ineffective');
    const result = {name, renderer, check};
    if (!frames) return result;
    for (let i = 0; i < warmup; i++) { await frame(); engine.pose(i); engine.draw(); }
    const submit = [], total = [], intervals = [];
    let previous = await frame();
    for (let i = 0; i < frames; i++) {
      const begin = performance.now();
      engine.pose(i);
      const start = performance.now();
      engine.draw();
      const stop = performance.now();
      submit.push(stop - start);
      total.push(stop - begin);
      const now = await frame();
      intervals.push(now - previous);
      previous = now;
    }
    const gpu = await gpuTimes(gl, engine, queries);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('Context loss or WebGL error');
    return {...result, submit, total, intervals, gpu};
  } finally { engine.dispose(); }
}
