import {watchDisplayDensity} from './display_density.js';

// A retained, resolution-independent SVG layer. It leaves labels, units,
// focus and interaction policy to the host. A separate guide can inspect a
// sample without repainting the plot. No timer runs between changes.
let serial = 0;
export function mountSeriesChart(svg, series, {
  mode = 'trend', ink = '#0c887e', palette = ['#164886', '#00a2c0', '#25c998', '#f0cc52', '#f96038'],
  markers = true
} = {}) {
  if (svg?.localName !== 'svg' || !Array.isArray(palette) || palette.length < 2 ||
      !['heat', 'trend'].includes(mode)) throw new TypeError('Expected an SVG, a palette and a valid mode');
  const doc = svg.ownerDocument;
  const host = doc.defaultView;
  const {hardwareConcurrency, deviceMemory} = host.navigator ?? {};
  const maxColumns = hardwareConcurrency <= 4 || deviceMemory <= 4 ? 2048 : 4096;
  const group = doc.createElementNS(svg.namespaceURI, 'g');
  const base = 'af-plot-' + (++serial) + '-';
  function element(parent, tag, attrs) {
    const node = doc.createElementNS(svg.namespaceURI, tag);
    for (const key in attrs) node.setAttribute(key, attrs[key]);
    parent.appendChild(node);
    return node;
  }
  const defs = element(group, 'defs', {});
  function ramp(id, stops) {
    const gradient = element(defs, 'linearGradient', {
      id: base + id, x1: 0, x2: 0, y1: 100, y2: 0, gradientUnits: 'userSpaceOnUse'
    });
    stops.forEach(([color, opacity], i) => element(gradient, 'stop', {
      offset: i / (stops.length - 1), 'stop-color': color, 'stop-opacity': opacity
    }));
    return 'url(#' + base + id + ')';
  }
  const wash = ramp('wash', [[ink, .018], [ink, .14], [ink, .36]]);
  const heat = ramp('heat', palette.map(c => [c, 1]));
  const area = element(group, 'path', {'data-layer': 'area'});
  const lines = element(group, 'g', {fill: 'none', stroke: '#fff', 'stroke-opacity': .31});
  // Relative level curves interpolate the same measured envelope to its
  // baseline. These are only for zero-based, non-negative magnitudes.
  const levels = [];
  const stroke = element(group, 'path', {
    fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    'vector-effect': 'non-scaling-stroke', 'data-layer': 'line'
  });
  const dots = element(group, 'g', {'data-layer': 'samples'});
  let previous, lastMode, lastWidth, request = null, disposed = false;
  function paint(width) {
    if (disposed || !width) return;
    // Use real columns for dense traces. Marker size and spacing stay in
    // CSS units and the cursor always addresses the unabridged samples.
    const density = Math.max(1, Math.min(3, host.devicePixelRatio || 1));
    const next = series.geometry(Math.min(width * density, maxColumns));
    if (previous === next && lastMode === mode && (width === lastWidth || !markers || next.indices.length > 48)) return;
    const heated = mode === 'heat';
    if (next !== previous) {
      area.setAttribute('d', next.area);
      stroke.setAttribute('d', next.line);
    }
    if (lastMode !== mode) {
      area.setAttribute('fill', heated ? heat : wash);
      area.setAttribute('fill-opacity', heated ? .86 : 1);
      stroke.setAttribute('stroke', heated ? heat : ink);
      stroke.setAttribute('stroke-width', heated ? 1.8 : 2.45);
    }
    const contour = heated && next.low === 0 && next.indices.length <= 128;
    lines.setAttribute('display', contour ? 'inline' : 'none');
    if (contour && (next !== previous || lastMode !== mode)) {
      for (let i = 1; i < 10; i++) {
        const level = levels[i] ??= element(lines, 'path', {
          transform: 'translate(0 ' + (100 - i*10) + ') scale(1 ' + i/10 + ')',
          'vector-effect': 'non-scaling-stroke', 'stroke-width': .85
        });
        level.setAttribute('d', next.line);
      }
    }
    const count = markers && !heated && next.indices.length <= Math.min(48, width / 12) ? next.indices.length : 0;
    while (dots.childElementCount > count) dots.lastChild.remove();
    for (let i = 0; i < count; i++) {
      const dot = dots.children[i] ?? element(dots, 'ellipse', {
        fill: ink, stroke: 'var(--chart-surface, white)', 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke'
      });
      dot.setAttribute('cx', next.xy[2*i]);
      dot.setAttribute('cy', next.xy[2*i+1]);
      dot.setAttribute('rx', 3200 / width);
      dot.setAttribute('ry', 320 / Math.max(1, height));
    }
    previous = next;
    lastMode = mode;
    lastWidth = width;
  }
  const original = Array.from(svg.childNodes);
  const box = svg.getAttribute('viewBox'), aspect = svg.getAttribute('preserveAspectRatio');
  let width = svg.clientWidth, height = svg.clientHeight;
  paint(width);
  svg.setAttribute('viewBox', '0 0 1000 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.replaceChildren(group);
  const observer = new host.ResizeObserver(entries => {
    const rect = entries[0].contentRect;
    if (disposed || (width === rect.width && height === rect.height)) return;
    if (height !== rect.height) lastWidth = undefined;
    width = rect.width; height = rect.height;
    paint(width);
  });
  observer.observe(svg);
  const stopDensity = watchDisplayDensity(invalidate, host);
  function invalidate() {
    if (!disposed && request === null) request = host.requestAnimationFrame(draw);
  }
  function draw() {
    if (disposed) return;
    if (request !== null) host.cancelAnimationFrame(request);
    request = null;
    paint(width);
  }
  return {
    setMode(next) {
      if (!['heat', 'trend'].includes(next)) throw new RangeError('Unknown plot mode');
      mode = next;
      draw();
    },
    draw,
    invalidate,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      stopDensity();
      if (request !== null) host.cancelAnimationFrame(request);
      if (group.parentNode !== svg) return;
      svg.replaceChildren(...original);
      for (const [name, value] of [['viewBox', box], ['preserveAspectRatio', aspect]]) {
        if (value === null) svg.removeAttribute(name);
        else svg.setAttribute(name, value);
      }
    }
  };
}
