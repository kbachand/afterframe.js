// Device scale can change without a change in CSS size when moving between
// displays. Share one media query per window and re-arm it at the new ratio.
const displays = new WeakMap();

function density(host) {
  const value = host.devicePixelRatio;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

export function watchDisplayDensity(onChange, host = globalThis) {
  if (typeof onChange !== 'function') throw new TypeError('Expected a density callback');
  let display = displays.get(host);
  if (!display) {
    const listeners = new Set();
    let ratio = density(host), query;
    function arm() {
      query?.removeEventListener?.('change', update);
      query = host.matchMedia?.('(resolution: ' + ratio + 'dppx)');
      query?.addEventListener?.('change', update);
    }
    function update() {
      const next = density(host);
      if (next === ratio || !listeners.size) return;
      ratio = next;
      arm();
      // A handler can dispose one plot and mount another in its place.
      for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try { listener(next); }
        catch (error) { queueMicrotask(() => { throw error; }); }
      }
    }
    arm();
    host.addEventListener?.('resize', update);
    display = {
      listeners,
      stop() {
        query?.removeEventListener?.('change', update);
        host.removeEventListener?.('resize', update);
        displays.delete(host);
      }
    };
    displays.set(host, display);
  }
  const listener = next => onChange(next);
  display.listeners.add(listener);
  return () => {
    if (display.listeners.delete(listener) && !display.listeners.size) display.stop();
  };
}
