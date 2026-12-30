import {createFrameFeedback} from './frame_feedback.js';
import {compileVectorGraph} from './vector_graph.js';
import {createNodeFiber} from './node_fiber.js';

// A cold draw can leave deferred driver work in front of a second canvas.
// Fence just the submitted batch. Never spin or wait inside the driver, and
// abandon optional warmup promptly if the context cannot report completion.
export async function waitForSubmission(gl,signal,deadline) {
  if (!Number.isFinite(deadline) || signal?.aborted || performance.now() >= deadline || gl.isContextLost() ||
      !gl.fenceSync || !gl.clientWaitSync || !gl.deleteSync) return false;
  let fence;
  try {
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    if (!fence) return false;
    gl.flush();
    // WebGL must return to the event loop before a fence can signal.
    // Start with a task, then back off only while this submission is busy.
    // A new submission gets its own fast probe even after a slow pipeline.
    let delay = 0;
    do {
      if (delay === 0 && globalThis.scheduler?.postTask) {
        await globalThis.scheduler.postTask(() => {}, {priority:'user-visible'});
      } else {
        await new Promise(resolve => setTimeout(resolve,delay));
      }
      if (signal?.aborted || performance.now() >= deadline || gl.isContextLost()) return false;
      const status = gl.clientWaitSync(fence,0,0);
      if (status !== gl.TIMEOUT_EXPIRED) {
        return status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED;
      }
      delay = Math.min(4,delay ? delay * 2 : 1);
    } while (performance.now() < deadline);
    return false;
  } catch {
    // Fences are optional. A broken sync implementation still gets a full draw.
    return false;
  } finally {
    if (fence) {
      try { gl.deleteSync(fence); } catch { /* Context already released. */ }
    }
  }
}

// Probe at the start of a continuous animation, then only occasionally on a
// fast device. A second slot lets CPU work overlap the preceding GPU pass.
// Always test the oldest submission first, without waiting on the driver.
export function createCarbonGate(gl, {probeEvery = 60, maxWaitMs = 500, maxInFlight = 1} = {}) {
  if (!Number.isInteger(probeEvery) || probeEvery < 1 || probeEvery > 600 ||
      (maxInFlight !== 1 && maxInFlight !== 2) ||
      !Number.isFinite(maxWaitMs) || maxWaitMs < 16 || maxWaitMs > 5000) {
    throw new RangeError('Invalid Carbon gate limits');
  }
  const supported = !!(gl?.fenceSync && gl.clientWaitSync && gl.deleteSync && gl.isContextLost);
  const fences = new Array(maxInFlight), times = new Float64Array(maxInFlight);
  let count = 0, retryAt = -Infinity, skip = 0, clean = 0, busy = false, disabled = !supported, disposed = false;
  function retire() {
    try { gl.deleteSync(fences[0]); } catch { /* Context already gone. */ }
    if (--count) {
      fences[0] = fences[1];
      times[0] = times[1];
    }
    fences[count] = null;
  }
  function reset() {
    while (count) retire();
    clean = skip = 0;
    disabled = !supported;
    retryAt = -Infinity;
    busy = false;
  }
  function unavailable() {
    while (count) retire();
    disabled = true;
    return true;
  }
  function ready(time) {
    if (!count) return true;
    try {
      if (!Number.isFinite(time) || time < times[count - 1] - maxWaitMs || gl.isContextLost()) return unavailable();
      while (count) {
        const status = gl.clientWaitSync(fences[0], 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) {
          if (time - times[0] >= maxWaitMs) {
            // A long first frame need not disable sensing for the whole visit.
            reset();
            retryAt = time + maxWaitMs;
            return true;
          }
          busy = count === maxInFlight;
          clean = skip = 0;
          return !busy;
        }
        if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) return unavailable();
        retire();
      }
      busy = false;
      if (++clean >= 3) skip = probeEvery - 1;
      return true;
    } catch { return unavailable(); }
  }
  function submitted(time, pressure = false) {
    if (disabled || disposed || count === maxInFlight || time < retryAt || !Number.isFinite(time)) return;
    if (pressure) clean = skip = 0;
    if (skip) { skip--; return; }
    try {
      if (gl.isContextLost()) return;
      // Presentation flushes the context. Never force a round trip or a
      // second flush in an animation loop.
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) { unavailable(); return; }
      fences[count] = fence;
      times[count++] = time;
    } catch { unavailable(); }
  }
  return Object.freeze({ready, submitted, reset,
    get busy() { return !disabled && busy; },
    dispose() { reset(); disposed = true; }
  });
}

// Extend plain records without executing accessors or masking invalid
// prototypes before the vector compiler validates its inputs.
function withControl(record, control) {
  if (!record || typeof record !== 'object' ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(record))) {
    throw new TypeError('Expected a plain Carbon Fiber record');
  }
  if (Object.hasOwn(record,'carbon')) throw new TypeError('The carbon control vector is reserved');
  const out = Object.create(null);
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record,key);
    if (!Object.hasOwn(descriptor,'value')) throw new TypeError('Expected a data property');
    out[key] = descriptor.value;
  }
  out.carbon = control;
  return out;
}

// A single timing source and a single graph for an entire pass chain. The
// host chooses which prepared resources a new tier can select. No render
// callbacks, asynchronous work or allocations are scheduled by this link.
export function createCarbonFiber(gl, {
  maxScale = 1.25, nodes = {}, bindings = {}, ...options
} = {}) {
  const monitor = createFrameFeedback(gl, {...options, maxScale});
  const values = new Float32Array([1, 0, 0, 0]);
  const definitions = withControl(nodes, {op:'vec', args:['scale','pressure','headroom','tier']});
  const targets = withControl(bindings, {cell:{value:values}});
  // A pass that consumes just the control vector needs no graph, derived
  // cells or destination writers. Keep the full compiler for custom nodes,
  // including unused ones, so malformed definitions are always rejected.
  const direct = Object.keys(definitions).length === 1 && Object.keys(targets).length === 1;
  const link = direct ? null : createNodeFiber(compileVectorGraph(monitor.signals, definitions), targets);
  const sample = direct ? {} : null;
  let revision = -1, disposed = false;
  // A clock tick alone does not dirty hundreds of held instance rows.
  // Explicit sync(true) also repairs destinations edited by the host.
  function sync(force = false) {
    if (disposed || (!force && monitor.revision === revision)) return false;
    if (link) link.sample(0);
    else {
      monitor.signals.sample(0, sample);
      if (values.length !== 4) throw new TypeError('Fiber vector storage changed');
      values[0] = sample.scale;
      values[1] = sample.pressure;
      values[2] = sample.headroom;
      values[3] = sample.tier;
    }
    revision = monitor.revision;
    return true;
  }
  return Object.freeze({
    monitor, values, sync,
    begin(time) {
      if (!monitor.begin(time)) return false;
      try { sync(); }
      catch (error) { monitor.end(); throw error; }
      return true;
    },
    end: monitor.end,
    reset() { if (!disposed) { monitor.reset(); sync(); } },
    dispose() {
      if (disposed) return;
      disposed = true;
      link?.dispose();
      monitor.dispose();
    }
  });
}
