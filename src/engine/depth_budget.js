// Compare two ways of drawing the same opaque geometry. Sample completed
// Carbon windows only. No additional timers, synchronisation or scene renders.
export function createDepthBudget(monitor, {initial = false, minSaving = .06, minGpuMs = 1} = {}) {
  if (!monitor || !Number.isInteger(monitor.revision) || typeof monitor.signals?.sample !== 'function' ||
      typeof initial !== 'boolean' || !(minSaving > 0 && minSaving < 1 && Number.isFinite(minSaving)) ||
      !(minGpuMs >= 0 && Number.isFinite(minGpuMs))) throw new TypeError('Invalid depth budget options');

  const sample = {};
  let enabled, key, revision, stage, scale, wait, count, baseGPU, baseCPU, gpu, cpu;
  function clear() { count = gpu = cpu = 0; }
  function reset(view = 0) {
    enabled = initial;
    key = view;
    scale = undefined;
    revision = monitor.revision;
    stage = 'baseline';
    wait = 1;
    clear();
    return enabled;
  }
  reset();
  function finish(accept) {
    enabled = accept ? !initial : initial;
    stage = 'hold';
    wait = 12;
    clear();
    return enabled;
  }
  function update(view = 0) {
    if (view !== key) return reset(view);
    if (revision === monitor.revision) return enabled;
    const gap = monitor.revision - revision;
    revision = monitor.revision;
    monitor.signals.sample(0, sample);
    const {gpuValid,gpuMs,cpuMs,cpuLoad,scale:nextScale} = sample;
    // A reset, resize or lost timer invalidates both sides of a comparison.
    if (gap !== 1 || !gpuValid || !(gpuMs > 0 && Number.isFinite(gpuMs)) ||
        !(cpuMs >= 0 && Number.isFinite(cpuMs)) || !(nextScale > 0) ||
        (scale !== undefined && scale !== nextScale)) return reset(view);
    scale = nextScale;
    if (stage === 'hold') {
      // Keep the winner for this view. Only retry a rejected trial after
      // sustained changes in the cost of the original path.
      if (enabled !== initial || wait-- > 0 || Math.abs(gpuMs - baseGPU) < baseGPU * .3) return enabled;
      return reset(view);
    }
    if (cpuLoad > .7 || (stage === 'baseline' && cpuMs >= gpuMs)) {
      if (stage === 'trial') return finish(false);
      clear();
      return enabled;
    }
    if (wait > 0) { wait--; return enabled; }
    if (stage === 'baseline' && gpuMs < minGpuMs) { clear(); return enabled; }
    if (stage === 'trial' && (gpuMs > baseGPU * 1.18 || cpuMs > baseCPU + Math.max(.35,baseCPU * .3)))
      return finish(false);
    // Require consistent windows on both paths. Exclude the first window
    // after every switch to drain outstanding asynchronous timer queries.
    if (count && Math.abs(gpuMs - gpu / count) > gpu / count * .2) {
      if (stage === 'trial') return finish(false);
      clear();
    }
    gpu += gpuMs;
    cpu += cpuMs;
    if (++count < 2) return enabled;
    if (stage === 'baseline') {
      baseGPU = gpu / count;
      baseCPU = cpu / count;
      stage = 'trial';
      wait = 1;
      clear();
      enabled = !initial;
      return enabled;
    }
    const saving = baseGPU - gpu / count;
    return finish(saving >= baseGPU * minSaving && saving > Math.max(0,cpu / count - baseCPU));
  }
  return Object.freeze({update, reset, get enabled() { return enabled; }, get stage() { return stage; }});
}
