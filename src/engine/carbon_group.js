// Share measurement bandwidth, never WebGL objects. All members in a group
// use the same animation clock. No callbacks, frames or timers run at idle.
const ports = new WeakMap();

export function createCarbonGroup({maxQueriesPerFrame = 2} = {}) {
  if (!Number.isInteger(maxQueriesPerFrame) || maxQueriesPerFrame < 1 || maxQueriesPerFrame > 32) {
    throw new RangeError('Expected a budget of 1 to 32 GPU samples per frame');
  }
  const active = new Set(), waiting = new Set();
  let tick = -Infinity, prior = -Infinity, issued = 0, promotion = -Infinity;

  // These are estimates from independent timing windows, not GPU utilisation.
  // Missing timer results remain unknown, even on a mixed group of contexts.
  function sample(time, out = {}) {
    if (!Number.isFinite(time)) throw new RangeError('Expected a frame timestamp');
    let count = 0, reported = 0, timed = 0, cpuMs = 0, gpuMs = 0;
    for (const member of active) {
      if (time - member.last >= 250 || member.last > time) continue;
      count++;
      if (time - member.updated >= 2000) continue;
      reported++;
      cpuMs += member.cpu;
      if (member.valid) { timed++; gpuMs += member.gpu; }
    }
    out.active = count;
    out.reported = reported;
    out.timed = timed;
    out.cpuMs = cpuMs;
    out.gpuMs = gpuMs;
    return out;
  }

  const group = Object.freeze({sample});
  ports.set(group, () => {
    const totals = {};
    const member = {last:-Infinity, updated:-Infinity, cpu:0, gpu:0, valid:false};
    return {
      touch(time) {
        if (member.last === -Infinity) active.add(member);
        member.last = time;
      },
      request() {
        if (member.last < tick) return false;
        if (member.last !== tick) { prior = tick; tick = member.last; issued = 0; }
        waiting.add(member);
        if (issued >= maxQueriesPerFrame) return false;
        // FIFO across frames prevents a fixed draw order starving later charts.
        let available = maxQueriesPerFrame - issued;
        for (const next of waiting) {
          if (next === member) break;
          if (next.last < prior || tick - next.last >= 250) waiting.delete(next);
          else if (--available === 0) return false;
        }
        waiting.delete(member);
        issued++;
        return true;
      },
      report(values) {
        member.updated = member.last;
        member.cpu = values.cpuMs;
        member.gpu = values.gpuMs;
        member.valid = values.gpuValid;
      },
      promote(target, projectedLoad) {
        sample(member.last, totals);
        if (totals.active <= 1) return true;
        if (member.last - promotion < 550 || totals.reported < totals.active ||
            totals.cpuMs > target * .7 || totals.gpuMs - member.gpu + projectedLoad * target > target * .75) return false;
        promotion = member.last;
        return true;
      },
      reset() {
        active.delete(member);
        waiting.delete(member);
        member.last = member.updated = -Infinity;
      }
    };
  });
  return group;
}

export function joinCarbonGroup(group) {
  if (group === undefined) return;
  const join = ports.get(group);
  if (!join) throw new TypeError('Expected a Carbon group');
  return join();
}
