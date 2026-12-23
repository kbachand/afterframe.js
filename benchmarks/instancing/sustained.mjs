// Separate throughput experiment. The loader exposes the exact scene,
// validation and pose functions from the original isolated test.
import {prepare, pose, validate} from './workload.mjs';

const tick = () => new Promise(resolve => requestAnimationFrame(resolve));

export async function run(name, options) {
  const {width, height, columns, rows, warmup, frames, gpuSamples, batch} = options;
  const count = columns * rows;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  document.body.append(canvas);
  const gl = canvas.getContext('webgl2', {antialias:false, alpha:false, stencil:false,
    depth:true, preserveDrawingBuffer:false, premultipliedAlpha:false});
  if (!gl || gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height || devicePixelRatio !== 1) {
    throw Error('Missing WebGL 2 or wrong framebuffer size');
  }
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw Error('GPU timing unavailable');
  const device = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = gl.getParameter(device ? device.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const engine = await prepare(name, gl, options);
  const pending = [], values = [];
  try {
    // Stage every pose before the query. Use a fresh pose for every draw,
    // including the first draw of each block. Never replay a static image.
    const poses = Array.from({length:batch}, () => new Float32Array(count * 16));
    let step = 0;
    function stage() {
      for (const data of poses) pose(data, step++, columns, rows);
    }
    function draw() {
      for (const data of poses) {
        engine.matrices.set(data);
        engine.draw();
      }
    }
    function render(i) {
      pose(engine.matrices, i, columns, rows);
      engine.draw();
    }
    for (let i = 0; i < 5; i++) { await tick(); render(i); }
    const validation = [0, 19].map(i => validate(gl, () => render(i), count));
    if (validation[0].hash === validation[1].hash) throw Error('Unchanged reference frames');
    for (let i = 0; i < warmup; i++) { await tick(); stage(); draw(); }
    const cpu = [], submit = [], intervals = [];
    let last = await tick();
    for (let i = 0; i < frames; i++) {
      const start = performance.now();
      pose(engine.matrices, step++, columns, rows);
      const ready = performance.now();
      engine.draw();
      const end = performance.now();
      submit.push(end - ready);
      cpu.push(end - start);
      const now = await tick();
      intervals.push(now - last);
      last = now;
    }
    // Resume the sustained rate after collecting single-frame CPU samples.
    for (let i = 0; i < warmup; i++) { await tick(); stage(); draw(); }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error('Disjoint GPU clock before sampling');
    for (let i = 0; i < gpuSamples + 120 && (i < gpuSamples || pending.length); i++) {
      await tick();
      if (i < gpuSamples) {
        stage();
        const query = gl.createQuery();
        pending.push(query);
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        try { draw(); } finally { gl.endQuery(ext.TIME_ELAPSED_EXT); }
        gl.flush();
      }
      if (gl.isContextLost() || gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error('Interrupted GPU timer');
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        const time = gl.getQueryParameter(q, gl.QUERY_RESULT);
        gl.deleteQuery(q);
        if (!(Number.isFinite(time) && time > 0)) throw Error('Invalid elapsed time');
        values.push(time / (batch * 1e6));
      }
    }
    if (values.length !== gpuSamples || gl.getError() !== gl.NO_ERROR ||
        gl.getParameter(ext.GPU_DISJOINT_EXT) || gl.isContextLost()) throw Error('Invalid or incomplete GPU measurements');
    const lastPose = step - 1;
    const finalFrame = validate(gl, () => render(lastPose + 1), count);
    return {name, renderer, validation, context:gl.getContextAttributes(), isolation:crossOriginIsolated,
      submit, cpu, intervals, gpu:{supported:true, disjoint:0, dropped:0, values},
      final:{pose:lastPose + 1, hash:finalFrame.hash, uploadedBytes:finalFrame.uploadedBytes}};
  } finally {
    for (const q of pending) gl.deleteQuery(q);
    engine.release();
  }
}
