// Passive resource policy for optional work. Required imports, mesh detail,
// shadow filters and pixel ratio never depend on a network estimate.
const defer = Object.freeze({mode:'defer', parallel:0});
const limited = Object.freeze({mode:'limited', parallel:1});
const normal = Object.freeze({mode:'normal', parallel:4});
const fast = Object.freeze({mode:'fast', parallel:8});
const sources = new WeakMap();

function policy(offline, cellular, type, rtt, rate, recent) {
  if (offline || type === 'slow-2g' || type === '2g' || type === '3g' ||
      rtt >= 450 || (rate > 0 && rate < 1.5) || (recent && recent < 1.5)) return defer;
  if (cellular || rtt >= 200 || (rate > 0 && rate < 4) || (recent && recent < 4)) return limited;
  return (recent || rate) >= 8 ? fast : normal;
}

function positive(value) {
  return Number.isFinite(value) && value > 0 && Number.isFinite(Math.fround(value)) ? value : 0;
}

function connection(host) {
  try { return host.navigator?.connection; } catch { /* Privacy settings can hide the API. */ }
}

function snapshot(host, link, recent, out) {
  let offline, cellular, type, rate = 0, rtt = 0;
  try {
    offline = host.navigator?.onLine === false || link?.saveData;
    cellular = link?.type === 'cellular';
    rate = positive(link?.downlink);
    rtt = positive(link?.rtt);
    type = link?.effectiveType;
  } catch { /* Passive measurements still work without connection hints. */ }
  const current = policy(offline, cellular, type, rtt, rate, recent);
  out[0] = current.parallel;
  out[1] = recent || rate;
  out[2] = rtt;
  out[3] = recent ? 1 : 0;
  return current;
}

// One-shot readers don't need the observation or graph code in their bundles.
export function sampleCarbonNetwork(host = globalThis) {
  const out = new Float32Array(4), shared = sources.get(host);
  if (shared) shared.read(out);
  else snapshot(host, connection(host), 0, out);
  return out;
}

// Multiple optional queues share one listener set and one throughput estimate.
// The host can be a window, a worker, or an injected test environment.
function source(host) {
  const link = connection(host), listeners = new Set();
  let observer, expiry, measured = 0, last = -Infinity, changedAt = 0;
  const now = () => host.performance?.now?.() ?? Date.now();
  function read(out) {
    return snapshot(host, link, now() - last < 30000 ? measured : 0, out);
  }
  const values = new Float32Array(4);
  function notify() {
    const next = read(values);
    for (const listener of listeners) {
      try { listener(next, values); }
      catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }
  function reset() {
    last = -Infinity;
    changedAt = now();
    if (expiry !== undefined) host.clearTimeout(expiry);
    expiry = undefined;
    if (listeners.size) notify();
  }
  // A deferred queue may receive no more transfers. Wake it once the
  // estimate expires, without polling or restarting a timer on every entry.
  function expire() {
    expiry = undefined;
    if (!listeners.size) return;
    const remaining = last + 30000 - now();
    if (remaining > 0) expiry = host.setTimeout(expire, Math.ceil(remaining));
    else notify();
  }
  function observe(list) {
    if (!listeners.size) return;
    const time = now();
    let changed = false;
    for (const entry of list.getEntries()) {
      const bytes = entry.encodedBodySize, ms = entry.responseEnd - entry.responseStart;
      // Ignore cached, tiny, intercepted, stale and cross-origin responses.
      // Never retain a URL, issue a probe request or subscribe per frame.
      if (!(entry.transferSize > 0 && bytes >= 32768 && ms >= 8 && entry.responseStart > 0) ||
          entry.workerStart > 0 || entry.responseStart < changedAt || entry.responseEnd < last ||
          entry.responseEnd > time || time - entry.responseEnd >= 30000 ||
          !entry.name.startsWith(host.location.origin + '/')) continue;
      const mbps = positive(bytes * .008 / ms);
      if (!mbps) continue;
      measured = entry.responseEnd - last < 30000 ? measured * .4 + mbps * .6 : mbps;
      last = entry.responseEnd;
      changed = true;
    }
    if (!changed) return;
    if (expiry === undefined && host.setTimeout && host.clearTimeout) expire();
    notify();
  }
  function subscribe(listener) {
    listeners.add(listener);
    if (listeners.size > 1) return;
    link?.addEventListener?.('change', reset);
    host.addEventListener?.('online', reset);
    host.addEventListener?.('offline', reset);
    if (host.PerformanceObserver && host.location?.origin) {
      try {
        observer = new host.PerformanceObserver(observe);
        observer.observe({type:'resource', buffered:true});
      } catch { observer?.disconnect(); }
    }
  }
  function unsubscribe(listener) {
    if (!listeners.delete(listener) || listeners.size) return;
    observer?.disconnect();
    link?.removeEventListener?.('change', reset);
    host.removeEventListener?.('online', reset);
    host.removeEventListener?.('offline', reset);
    reset();
  }
  return {read, subscribe, unsubscribe};
}

export function createCarbonNetwork({host = globalThis, onChange} = {}) {
  let shared = sources.get(host);
  if (!shared) sources.set(host, shared = source(host));
  const values = new Float32Array(4);
  let latest, signals;
  function read() { return shared.read(values); }
  function sample() {
    read();
    return values;
  }
  function update(next, lanes) {
    values.set(lanes);
    if (latest === next) return;
    latest = next;
    onChange(next, values);
  }
  if (onChange) {
    latest = read();
    shared.subscribe(update);
  }
  return Object.freeze({read, sample,
    get signals() {
      if (signals) return signals;
      const trackNames = Object.freeze(['parallel','mbps','rttMs','measured']);
      return signals = Object.freeze({
        trackNames,
        fibers:Object.freeze(trackNames.map(track => Object.freeze({track, slot:track}))),
        sample(_time, out = {}) {
          read();
          out.parallel = values[0];
          out.mbps = values[1];
          out.rttMs = values[2];
          out.measured = values[3];
          return out;
        }
      });
    },
    dispose() { if (onChange) shared.unsubscribe(update); }
  });
}
