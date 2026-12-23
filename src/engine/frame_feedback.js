import {createGpuTimer} from '../draw-stream.mjs';

// The live source has the same sampling contract as a timeline. It never
// advances the clock when a second consumer samples the same window.
const tracks = Object.freeze(['frameMs','cpuMs','gpuMs','gpuValid','cpuLoad','gpuLoad','pressure','fillPressure','level','scale']);
const fibers = Object.freeze(tracks.map(track => Object.freeze({track, slot:track})));
const now = () => performance.now();

/** Optional host-level feedback. One begin/end pair covers every pass of a frame. */
export function createFrameFeedback(gl, {
  targetMs = 1000 / 60, minScale = .8, sampleEvery = 5, clock = now
} = {}) {
  if (!Number.isFinite(targetMs) || targetMs < 4 || targetMs > 100 ||
      !Number.isFinite(minScale) || minScale < .5 || minScale > 1 ||
      !Number.isInteger(sampleEvery) || sampleEvery < 1 || sampleEvery > 60 ||
      typeof clock !== 'function') throw new RangeError('Invalid frame feedback options');
  let timer, measuring = false, active = false, disposed = false;
  let started, previous, elapsed, count, cpu, gpu, queries, misses, cpuHot, gpuHot;
  let frames, recovery, cooldown, revision = 0, reason, pending, age, unavailable;
  const values = Object.create(null);
  function clear() {
    elapsed = count = cpu = gpu = queries = misses = cpuHot = gpuHot = 0;
  }
  function stopTimer() {
    timer?.dispose();
    timer = undefined;
    measuring = pending = false;
    age = 0;
  }
  function reset() {
    stopTimer();
    unavailable = active = false;
    previous = undefined;
    frames = recovery = cooldown = 0;
    reason = 'steady';
    clear();
    for (const key of tracks) values[key] = 0;
    values.scale = 1;
    revision++;
  }
  reset();
  function accept(interval, submit, device) {
    if (!(interval > 0 && interval < 250 && Number.isFinite(submit) && submit >= 0)) {
      clear();
      recovery = 0;
      return;
    }
    if (cooldown > 0) {
      cooldown -= interval;
      return;
    }
    elapsed += interval;
    count++;
    cpu += Math.min(submit, 250);
    if (interval > targetMs * 1.18) misses++;
    if (submit > targetMs * .84) cpuHot++;
    if (Number.isFinite(device) && device > 0 && device < 250) {
      gpu += device;
      queries++;
      if (device > targetMs * .87) gpuHot++;
    }
    if (elapsed < 550 || count < 10) return;
    const valid = queries >= 2;
    values.frameMs = elapsed / count;
    values.cpuMs = cpu / count;
    values.gpuMs = valid ? gpu / queries : 0;
    values.gpuValid = Number(valid);
    values.cpuLoad = values.cpuMs / targetMs;
    values.gpuLoad = values.gpuMs / targetMs;
    const missed = misses >= count * .45;
    const busyCPU = cpuHot >= count * .5;
    const busyGPU = valid && gpuHot >= queries * .6;
    // A browser-imposed cadence cap with two idle processors is not
    // evidence that reducing image quality will help.
    const slow = missed && (busyCPU || busyGPU || !valid || values.gpuLoad > .68 || values.cpuLoad > .68);
    const healthy = (misses <= count * .08 || (valid && values.gpuLoad < .4 && values.cpuLoad < .4)) &&
      values.cpuLoad < .67 && (!valid || values.gpuLoad < .68);
    reason = slow ? busyCPU && (!busyGPU || values.cpuLoad > values.gpuLoad) ? 'cpu' :
      busyGPU || (valid && values.gpuLoad > .68) ? 'gpu' : 'cadence' : 'steady';
    const old = values.level;
    if (slow) {
      values.level = Math.min(3, old + 1);
      recovery = 0;
    } else if (old && healthy) {
      if (++recovery >= 3) { values.level--; recovery = 0; }
    } else recovery = 0;
    values.pressure = values.level / 3;
    // CPU-only pressure can steer simulations and shadow refresh without
    // resizing an idle GPU. Keep each signal independent across recovery.
    if (slow && (reason !== 'cpu' || busyGPU)) values.fillPressure = Math.min(1, values.fillPressure + 1/3);
    values.fillPressure = Math.min(values.fillPressure, values.pressure);
    values.scale = values.fillPressure === 1 ? minScale : 1 - values.fillPressure * (1 - minScale);
    if (values.level !== old) cooldown = 850;
    revision++;
    clear();
  }
  function begin(time) {
    if (disposed || active || !Number.isFinite(time)) return false;
    if (previous !== undefined && (time <= previous || time - previous >= 250)) {
      clear();
      recovery = 0;
      previous = undefined;
      stopTimer();
    }
    active = true;
    if (gl && !unavailable && frames % sampleEvery === 0) {
      if (!timer) {
        try { timer = createGpuTimer(gl, {capacity:1}); }
        catch { unavailable = true; }
        if (!timer?.supported) unavailable = true;
      }
      if (!unavailable && !pending) measuring = timer.begin();
    }
    started = clock();
    timestamp = time;
    return true;
  }
  let timestamp;
  function end() {
    if (!active || disposed) return false;
    const duration = clock() - started;
    active = false;
    let device = null;
    if (measuring) {
      measuring = false;
      pending = timer.end();
      if (!pending) stopTimer();
    } else if (pending && ++age >= 2) {
      device = timer.poll();
      if (device !== null) { pending = false; age = 0; }
      // A disjoint interval can invalidate all outstanding query handles.
      // Never spin, retain an old cost or block a future sample indefinitely.
      else if (age >= 12) stopTimer();
    }
    frames++;
    if (previous !== undefined) accept(timestamp - previous, duration, device);
    previous = timestamp;
    return true;
  }
  const signals = Object.freeze({
    trackNames:tracks, fibers,
    sample(_time, out = {}) {
      if (disposed) throw new Error('Frame feedback is disposed');
      for (const key of tracks) out[key] = values[key];
      return out;
    }
  });
  return Object.freeze({
    signals, begin, end, reset,
    // Inject externally measured times instead of using begin/end.
    record(intervalMs, cpuMs, gpuMs = null) {
      if (disposed || active) return false;
      accept(intervalMs, cpuMs, gpuMs);
      return true;
    },
    get revision() { return revision; },
    get reason() { return reason; },
    get scale() { return values.scale; },
    get level() { return values.level; },
    dispose() { if (!disposed) { reset(); disposed = true; } }
  });
}
