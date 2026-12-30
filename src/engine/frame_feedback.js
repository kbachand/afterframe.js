import {joinCarbonGroup} from './carbon_group.js';
import {createGpuTimer} from '../draw-stream.mjs';

// The live source has the same sampling contract as a timeline. It never
// advances the clock when a second consumer samples the same window.
const tracks = Object.freeze(['frameMs','cpuMs','gpuMs','gpuValid','cpuLoad','gpuLoad','pressure','fillPressure','level','scale']);
const qualityTracks = Object.freeze([...tracks,'tier','headroom']);
const bindings = names => Object.freeze(names.map(track => Object.freeze({track, slot:track})));
const fibers = bindings(tracks), qualityFibers = bindings(qualityTracks);
const now = () => performance.now();

/** Optional host-level feedback. One begin/end pair covers every pass of a frame. */
export function createFrameFeedback(gl, {
  targetMs = 1000 / 60, minScale = .8, sampleEvery = 5, clock = now, maxScale, group, followCadence = false
} = {}) {
  const autoProbe = sampleEvery === 'auto';
  if (autoProbe) sampleEvery = 5;
  const extended = maxScale !== undefined;
  if (!extended) maxScale = 1;
  if (!Number.isFinite(targetMs) || targetMs < 4 || targetMs > 100 ||
      !Number.isFinite(minScale) || minScale < .5 || minScale > 1 ||
      !Number.isFinite(maxScale) || maxScale < 1 || maxScale > 2 ||
      !Number.isInteger(sampleEvery) || sampleEvery < 1 || sampleEvery > 60 ||
      typeof followCadence !== 'boolean' || typeof clock !== 'function') throw new RangeError('Invalid frame feedback options');
  const port = joinCarbonGroup(group);
  let nextProbe = 0, stride = sampleEvery, phase = 0, cadence = targetMs, late;
  let timer, measuring = false, active = false, disposed = false;
  let started, previous, elapsed, count, cpu, gpu, queries, misses, cpuHot, gpuHot;
  let peakGPU, frames, recovery, cooldown, revision = 0, reason, pending, age, unavailable;
  const values = Object.create(null);
  const adaptive = maxScale > 1, names = extended ? qualityTracks : tracks;
  let healthyWindows, backoff, spike, seenGPU, gain, candidate;
  let limit = maxScale, bounded = false;
  // The public tier keeps its three states. Above 1.5x, spend only
  // independently measured GPU headroom up to two further full steps.
  const normal = Math.min(maxScale,1.5);
  const steps = maxScale > 1.75 ? 4 : maxScale > 1.5 ? 3 : 2;
  const factor = step => step > 2 ? Math.min(maxScale,1 + step*.25) :
    step === 2 ? normal : step === 1 ? (1 + normal)*.5 : 1;
  function stepAt(scale) {
    if (scale === 1) return 0;
    let step = 0;
    while (step < steps && factor(step+1) <= scale) step++;
    return step;
  }
  // A completed sizing plan knows the real limit, including attachments.
  // Don't count a smaller target's history toward a larger promotion.
  function setScaleLimit(scale) {
    if (!Number.isFinite(scale) || scale < 1 || scale > 2) throw new RangeError('Invalid scale limit');
    if (disposed) return;
    bounded = true;
    const next = Math.min(maxScale,scale);
    if (limit !== next) {
      healthyWindows = 0;
      limit = next;
    }
  }
  function interrupt() {
    healthyWindows = recovery = 0;
    cadence = targetMs;
    stride = sampleEvery;
    clear();
  }
  function clear() {
    spike = false;
    elapsed = count = late = cpu = gpu = peakGPU = queries = misses = cpuHot = gpuHot = 0;
  }
  function stopTimer() {
    timer?.dispose();
    timer = undefined;
    measuring = pending = false;
    age = 0;
  }
  function reset() {
    port?.reset();
    nextProbe = 0;
    phase = 0;
    stride = sampleEvery;
    cadence = targetMs;
    stopTimer();
    unavailable = active = false;
    previous = undefined;
    frames = recovery = cooldown = healthyWindows = backoff = 0;
    gain = 1;
    seenGPU = false;
    reason = 'steady';
    clear();
    for (const key of names) values[key] = 0;
    values.scale = 1;
    revision++;
  }
  reset();
  function accept(interval, submit, device, activeFrame = false) {
    if (!(interval > 0 && interval < 250 && Number.isFinite(submit) && submit >= 0)) {
      interrupt();
      return;
    }
    if (cooldown > 0) {
      cooldown -= interval;
      return;
    }
    if (adaptive && (interval > targetMs * 2.4 || submit > targetMs * 1.5)) spike = true;
    elapsed += interval;
    count++;
    cpu += Math.min(submit, 250);
    if (interval > targetMs * 1.18) misses++;
    if (followCadence && interval > cadence * 1.25) late++;
    if (submit > targetMs * .84) cpuHot++;
    if (Number.isFinite(device) && device > 0 && device < 250) {
      if (adaptive) {
        if (!seenGPU) healthyWindows = 0;
        seenGPU = true;
        if (device > targetMs * 1.5) spike = true;
      }
      peakGPU = Math.max(peakGPU,device);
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
    if (activeFrame) port?.report(values);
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
    const old = values.level, oldGain = gain;
    // Extra detail should not turn 120 Hz into 60 Hz. Only surplus
    // pixels follow the faster clock. The authored floor, CPU/GPU load
    // signals and pressure thresholds remain relative to targetMs.
    const lostCadence = followCadence && late > count * .2;
    if (followCadence) {
      // A slower window while supersampling must not become the new
      // baseline. Relearn a slower display only at the authored scale.
      cadence = Math.min(gain > 1 ? cadence : targetMs, Math.max(4, values.frameMs));
    }
    // A promoted pass gives back its extra pixels before invoking the
    // ordinary pressure policy. Ignore a single missed frame. Never promote
    // on a capped cadence just because the GPU happens to be idle.
    const retreat = adaptive && gain > 1 &&
      (slow || lostCadence || misses > count * .2 || busyGPU || (valid && values.gpuLoad > .84) ||
       (gain > normal && (!valid || values.gpuLoad > .65 || misses > count*.1)));
    if (retreat) {
      if (!slow) reason = busyGPU || values.gpuLoad > .84 ? 'gpu' : 'cadence';
      const step = stepAt(gain);
      gain = gain > normal ? normal : factor(gain > factor(step) ? step : step - 1);
      healthyWindows = recovery = 0;
      backoff = 8;
    } else if (slow) {
      values.level = Math.min(3, old + 1);
      recovery = 0;
    } else if (old && healthy) {
      if (++recovery >= 3) { values.level--; recovery = 0; }
    } else recovery = 0;
    values.pressure = values.level / 3;
    // CPU-only pressure can steer simulations and shadow refresh without
    // resizing an idle GPU. Keep each signal independent across recovery.
    if (slow && !retreat && (reason !== 'cpu' || busyGPU)) values.fillPressure = Math.min(1, values.fillPressure + 1/3);
    values.fillPressure = Math.min(values.fillPressure, values.pressure);
    values.scale = values.fillPressure === 1 ? minScale : 1 - values.fillPressure * (1 - minScale);
    if (extended) {
      gain = Math.min(gain,limit);
      const step = stepAt(gain);
      const next = Math.min(limit, factor(Math.min(steps,step+1)));
      let target = next;
      const gpuCost = values.gpuMs / cadence, cpuCost = values.cpuMs / cadence;
      let projected = gpuCost * (next/gain)**2;
      // At most one intermediate resize per regular step. Only a real GPU
      // reading can justify it. Require a wider safety margin than a full
      // step and keep the smallest safe proposal across the entire streak.
      if (bounded && valid && projected >= (step < 2 ? .66 : .48) &&
          gain === factor(step) && next - gain >= .125) {
        const middle = (gain+next)*.5;
        const cost = gpuCost * (middle/gain)**2;
        if (cost < (step < 2 ? .60 : .44) && misses === 0) {
          target = middle;
          projected = cost;
        }
      }
      values.headroom = Math.max(0, 1 - Math.max(cpuCost, projected, misses / count, late / count));
      // A timer-less browser needs six clean windows per step. A recently
      // disjoint timer may not masquerade as a new timer-less device.
      const spare = adaptive && !old && !values.level && !retreat && !backoff && !spike && target > gain &&
        late <= count * .05 && (!bounded || !valid || peakGPU * (target/gain)**2 < cadence * .92) &&
        (step < 2 || (valid && projected < .48 && cpuCost < .4 && misses === 0)) &&
        misses <= count * .05 && values.frameMs <= targetMs * 1.04 &&
        cpuCost < (valid ? .55 : .4) && (valid ? projected < .66 : !seenGPU && (!gl || unavailable));
      if (backoff && !retreat) backoff--;
      if (!spare) healthyWindows = 0;
      else {
        candidate = healthyWindows ? Math.min(candidate,target) : target;
        if (++healthyWindows >= (valid ? 3 : 6)) {
          // Neighbours can deny extra pixels, never the authored resolution.
          if (!activeFrame || !port || port.promote(cadence, gpuCost * (candidate/gain)**2)) {
            gain = candidate;
            healthyWindows = 0;
          }
        }
      }
      values.tier = Math.min(2,stepAt(gain));
      values.scale *= gain;
    }
    if (values.level !== old) cooldown = 850;
    if (autoProbe && activeFrame) {
      // Aim for four asynchronous readings per healthy window. Shorten
      // the interval immediately on pressure, resizes or uncertain data.
      const quiet = valid && !misses && !late && !spike && !old && !values.level && gain === oldGain &&
        values.cpuMs < cadence * .55 && peakGPU < cadence * .65;
      // Odd gaps alternate frame parity, including for double-buffered jobs.
      // Vary the gap to avoid repeatedly sampling one phase of a longer job.
      stride = quiet ? Math.min(31, Math.max(sampleEvery, 2 * Math.floor((count + 4) / 8) - 1)) : sampleEvery;
      nextProbe = Math.min(nextProbe, frames + stride - 1);
    }
    revision++;
    clear();
  }
  function begin(time) {
    if (disposed || active || !Number.isFinite(time)) return false;
    if (previous !== undefined && (time <= previous || time - previous >= 250)) {
      interrupt();
      previous = undefined;
      port?.reset();
      nextProbe = frames;
      stopTimer();
    }
    active = true;
    port?.touch(time);
    if (autoProbe && stride > sampleEvery && previous !== undefined && time - previous > cadence * 1.25) {
      stride = sampleEvery;
      nextProbe = Math.min(nextProbe, frames);
    }
    if (gl && !unavailable && (port || autoProbe ? frames >= nextProbe : frames % sampleEvery === 0)) {
      if (!timer) {
        try { timer = createGpuTimer(gl, {capacity:1}); }
        catch { unavailable = true; }
        if (!timer?.supported) unavailable = true;
      }
      if (!unavailable && !pending && (!port || port.request())) {
        measuring = timer.begin();
        const stagger = stride > sampleEvery && ++phase % 3 === 0;
        nextProbe = frames + stride - (stagger ? 2 : 0);
      }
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
    if (previous !== undefined) accept(timestamp - previous, duration, device, true);
    previous = timestamp;
    return true;
  }
  const signals = Object.freeze({
    trackNames:names, fibers:extended ? qualityFibers : fibers,
    sample(_time, out = {}) {
      if (disposed) throw new Error('Frame feedback is disposed');
      // Keep monomorphic property stores when one snapshot feeds many
      // consumers. Preserve the public track order and the legacy layout.
      out.frameMs = values.frameMs;
      out.cpuMs = values.cpuMs;
      out.gpuMs = values.gpuMs;
      out.gpuValid = values.gpuValid;
      out.cpuLoad = values.cpuLoad;
      out.gpuLoad = values.gpuLoad;
      out.pressure = values.pressure;
      out.fillPressure = values.fillPressure;
      out.level = values.level;
      out.scale = values.scale;
      if (extended) {
        out.tier = values.tier;
        out.headroom = values.headroom;
      }
      return out;
    }
  });
  return Object.freeze({
    signals, begin, end, reset, setScaleLimit,
    // Inject externally measured times instead of using begin/end.
    record(intervalMs, cpuMs, gpuMs = null) {
      if (disposed || active) return false;
      accept(intervalMs, cpuMs, gpuMs);
      return true;
    },
    get revision() { return revision; },
    get reason() { return reason; },
    get cadenceMs() { return cadence; },
    get scale() { return values.scale; },
    get level() { return values.level; },
    get tier() { return values.tier ?? 0; },
    dispose() { if (!disposed) { reset(); disposed = true; } }
  });
}
