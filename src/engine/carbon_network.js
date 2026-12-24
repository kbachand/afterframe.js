// Passive resource policy for optional work. Required imports, mesh detail,
// shadow filters and pixel ratio never depend on a network estimate.
const defer = Object.freeze({mode:'defer', parallel:0});
const limited = Object.freeze({mode:'limited', parallel:1});
const normal = Object.freeze({mode:'normal', parallel:4});
const fast = Object.freeze({mode:'fast', parallel:8});

export function createCarbonNetwork({host = globalThis, onChange} = {}) {
  const nav = host.navigator;
  let link, observer, disposed = false, latest, measured = 0, last = -Infinity, changedAt = 0;
  try { link = nav?.connection; } catch { /* Privacy settings can hide the API. */ }
  const now = () => host.performance?.now?.() ?? Date.now();
  function read() {
    const recent = now() - last < 30000 ? measured : 0;
    let cellular, rate, rtt, type;
    try {
      if (nav?.onLine === false || link?.saveData) return defer;
      cellular = link?.type === 'cellular';
      rate = link?.downlink;
      rtt = link?.rtt;
      type = link?.effectiveType;
    } catch { /* Passive measurements still work without connection hints. */ }
    if (type === 'slow-2g' || type === '2g' || type === '3g' ||
        rtt >= 450 || (rate > 0 && rate < 1.5) || (recent && recent < 1.5)) return defer;
    if (cellular || rtt >= 200 || (rate > 0 && rate < 4) || (recent && recent < 4)) return limited;
    return (recent || rate) >= 8 ? fast : normal;
  }
  function notify() {
    if (disposed) return;
    const next = read();
    if (next === latest) return;
    latest = next;
    onChange?.(next);
  }
  function reset() {
    last = -Infinity;
    changedAt = now();
    measured = 0;
    notify();
  }
  function observe(list) {
    if (disposed) return;
    const time = now();
    for (const entry of list.getEntries()) {
      const bytes = entry.encodedBodySize, ms = entry.responseEnd - entry.responseStart;
      // Ignore cached, tiny, intercepted, stale and cross-origin responses.
      // Never retain a URL, issue a probe request or subscribe per frame.
      if (!(entry.transferSize > 0 && bytes >= 32768 && ms >= 8 && entry.responseStart > 0) ||
          entry.workerStart > 0 || entry.responseStart < changedAt || entry.responseEnd < last || time - entry.responseEnd >= 30000 ||
          !entry.name.startsWith(host.location.origin + '/')) continue;
      const mbps = bytes * .008 / ms;
      measured = entry.responseEnd - last < 30000 ? measured * .4 + mbps * .6 : mbps;
      last = entry.responseEnd;
    }
    notify();
  }
  latest = read();
  if (onChange) {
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
  return Object.freeze({read, dispose() {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    link?.removeEventListener?.('change', reset);
    host.removeEventListener?.('online', reset);
    host.removeEventListener?.('offline', reset);
  }});
}
