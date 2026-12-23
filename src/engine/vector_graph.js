// Numeric operations have fixed inputs and widths. Compilation resolves names
// once. A connection only reads its own staged cells and its timeline sample.
const arithmetic = new Map([
  ['add', (a, b) => a + b],
  ['subtract', (a, b) => a - b],
  ['multiply', (a, b) => a * b],
  ['mix', (a, b, t) => t === 0 ? a : t === 1 ? b : a + (b - a) * t],
  ['clamp', (x, lo, hi) => {
    if (lo > hi) throw new RangeError('Reversed clamp bounds');
    return Math.max(lo, Math.min(hi, x));
  }],
  ['smoothstep', (lo, hi, x) => {
    if (lo >= hi) throw new RangeError('Expected increasing smoothstep edges');
    const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
    return t * t * (3 - 2 * t);
  }]
]);

function widthOf(op, args) {
  const width = Math.max(...args.map(a => a.width));
  const formula = arithmetic.get(op);
  if (formula) {
    if (args.length !== formula.length || args.some(a => a.width !== 1 && a.width !== width)) {
      throw new TypeError('Invalid operand count or width for ' + op);
    }
    return width;
  }
  if (op === 'vec') {
    if (args.length < 2 || width !== 1) throw new TypeError('Expected two to four scalar components');
    return args.length;
  }
  const count = op === 'length' ? 1 : op === 'normalize' && args.length === 1 ? 1 : 2;
  if (!['length', 'normalize', 'dot', 'reflect', 'cross'].includes(op)) throw new TypeError('Unknown vector operation');
  if (args.length !== count || width < 2 || args.some(a => a.width !== width) || (op === 'cross' && width !== 3)) {
    throw new TypeError('Invalid vector count or width for ' + op);
  }
  return op === 'dot' || op === 'length' ? 1 : width;
}

function magnitude(v) {
  if (v.length === 2) return Math.hypot(v[0], v[1]);
  if (v.length === 3) return Math.hypot(v[0], v[1], v[2]);
  return Math.hypot(v[0], v[1], v[2], v[3]);
}
function lane(input, i) { return input.width === 1 ? input.value : input.value[i]; }
function finite(value) {
  if (!Number.isFinite(value)) throw new RangeError('Nonfinite vector graph result');
  return value;
}

function operation(op, args, out) {
  const [a, b, c] = args, width = out.width, v = out.value;
  const formula = arithmetic.get(op);
  if (formula) {
    if (width === 1) return () => { out.value = finite(formula(a.value, b.value, c?.value)); };
    return () => {
      for (let i = 0; i < width; i++) v[i] = formula(lane(a, i), lane(b, i), c && lane(c, i));
    };
  }
  if (op === 'vec') return () => {
    for (let i = 0; i < width; i++) v[i] = args[i].value;
  };
  const x = a.value, y = b?.value;
  if (op === 'length') return () => { out.value = finite(magnitude(x)); };
  if (op === 'dot') return () => {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * y[i];
    out.value = finite(sum);
  };
  if (op === 'cross') return () => {
    v[0] = x[1] * y[2] - x[2] * y[1];
    v[1] = x[2] * y[0] - x[0] * y[2];
    v[2] = x[0] * y[1] - x[1] * y[0];
  };
  if (op === 'reflect') return () => {
    const length = magnitude(y);
    if (!length) { v.set(x); return; }
    let dot = 0;
    for (let i = 0; i < width; i++) dot += x[i] * (y[i] / length);
    for (let i = 0; i < width; i++) v[i] = x[i] - 2 * dot * (y[i] / length);
  };
  // Normalize the fallback as well. Two zero directions produce a zero
  // vector, without an arbitrary axis or a division by zero.
  return () => {
    let source = x, length = magnitude(x);
    if (!length && y) { source = y; length = magnitude(y); }
    for (let i = 0; i < width; i++) v[i] = length ? source[i] / length : 0;
  };
}

function record(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field || !Object.hasOwn(field, 'value')) throw new TypeError('Expected a graph data property');
  return field.value;
}
function label(slot) {
  if (typeof slot !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(slot) ||
      slot.startsWith('gl_') || slot.includes('__') || slot === 'constructor' || slot === 'prototype') {
    throw new TypeError('Invalid vector graph name');
  }
}
function list(values, min) {
  if (!Array.isArray(values) || values.length < min || values.length > 4 ||
      Object.keys(values).length !== values.length) throw new TypeError('Expected a bounded list of operands');
  return Array.from({length: values.length}, (_, i) => data(values, i));
}

class VectorGraph {
  #plan;
  constructor(plan) {
    this.#plan = plan;
    this.widths = Object.freeze(Object.fromEntries([...plan.nodes].map(([name, node]) => [name, node.width])));
    Object.freeze(this);
  }
  static plan(source) { return source instanceof VectorGraph ? source.#plan : null; }
}

/** Compile up to 64 named operations over a loaded timeline. */
export function compileVectorGraph(timeline, definitions) {
  if (typeof timeline?.sample !== 'function' || !Array.isArray(timeline.trackNames) ||
      !timeline.trackNames.length || timeline.trackNames.length > 64 ||
      !Array.isArray(timeline.fibers) || timeline.fibers.length > 64 || !record(definitions)) {
    throw new TypeError('Expected a loaded timeline and vector definitions');
  }
  const names = Object.keys(definitions);
  if (!names.length || names.length > 64) throw new RangeError('Expected 1 to 64 vector operations');
  const declared = new Set(names), nodes = new Map(), pending = new Set(), tracks = new Map();
  function source(names) {
    for (const name of names) {
      if (typeof name !== 'string' || !timeline.trackNames.includes(name)) throw new RangeError('Unknown graph track');
    }
    return {width: names.length, tracks: names};
  }
  for (const binding of timeline.fibers) {
    const {slot} = binding;
    label(slot);
    if (nodes.has(slot) || Object.keys(binding).length !== 2 ||
        Object.hasOwn(binding, 'track') === Object.hasOwn(binding, 'tracks')) {
      throw new TypeError('Invalid graph source binding');
    }
    nodes.set(slot, source(Object.hasOwn(binding, 'tracks') ? list(binding.tracks, 2) : [binding.track]));
  }
  for (const name of names) {
    label(name);
    if (nodes.has(name)) throw new TypeError('Vector output conflicts with a source slot');
  }
  function operand(value) {
    if (typeof value === 'string') return resolve(value);
    if (Number.isFinite(value)) return {width: 1, value};
    if (record(value) && Object.keys(value).length === 1) {
      const track = data(value, 'track');
      if (!tracks.has(track)) tracks.set(track, source([track]));
      return tracks.get(track);
    }
    const tuple = list(value, 2);
    for (const number of tuple) {
      if (!Number.isFinite(number) || !Number.isFinite(Math.fround(number))) throw new RangeError('Invalid vector constant');
    }
    return {width: tuple.length, value: tuple};
  }
  function resolve(name) {
    if (nodes.has(name)) return nodes.get(name);
    if (!declared.has(name)) throw new RangeError('Unknown vector graph slot ' + name);
    if (pending.has(name)) throw new TypeError('Cycle in vector graph at ' + name);
    pending.add(name);
    const spec = data(definitions, name);
    if (!record(spec) || Object.keys(spec).length !== 2) throw new TypeError('Expected an operation and its arguments');
    const op = data(spec, 'op'), args = list(data(spec, 'args'), 1).map(operand);
    const node = {op, args, width: widthOf(op, args)};
    pending.delete(name);
    nodes.set(name, node);
    return node;
  }
  for (const name of names) resolve(name);
  return new VectorGraph({timeline, nodes});
}

// Link only the ancestors of selected outputs. A shared ancestor gets one
// instruction and one cell per connection, even with many consumers.
export function connectVectorGraph(graph, bindings) {
  const plan = VectorGraph.plan(graph);
  if (!plan) return null;
  const {timeline, nodes} = plan;
  const inputs = Object.create(null), cells = new Map(), readers = [], steps = [], scratch = {};
  let ready = false;
  const slots = Object.keys(bindings);
  if (!slots.length) throw new TypeError('Expected at least one vector graph destination');
  function link(node) {
    if (cells.has(node)) return cells.get(node);
    if (!node.op && !node.tracks) return node;
    const {width, tracks} = node;
    const cell = {width, value: width === 1 ? 0 : new Float32Array(width)};
    cells.set(node, cell);
    if (tracks) {
      if (width === 1) readers.push(pose => {
        const value = finite(pose[tracks[0]]), changed = !Object.is(cell.value, value);
        cell.value = value;
        return changed;
      });
      else readers.push(pose => {
        let changed = false;
        for (let i = 0; i < width; i++) {
          const value = finite(Math.fround(finite(pose[tracks[i]])));
          if (!Object.is(cell.value[i], value)) changed = true;
          cell.value[i] = value;
        }
        return changed;
      });
      return cell;
    }
    steps.push(operation(node.op, node.args.map(link), cell));
    if (width > 1) steps.push(() => {
      for (let i = 0; i < width; i++) finite(cell.value[i]);
    });
    return cell;
  }
  for (const slot of slots) {
    if (!nodes.has(slot)) throw new RangeError('Unknown vector graph output ' + slot);
    inputs[slot] = link(nodes.get(slot));
  }
  return {
    inputs, bindings: slots.map(slot => ({slot})),
    sample(time) {
      const pose = timeline.sample(time, scratch);
      // A live source may change without advancing time. Always read it,
      // and only reuse derived cells from a complete, successful evaluation.
      let changed = !ready;
      ready = false;
      for (let i = 0; i < readers.length; i++) if (readers[i](pose)) changed = true;
      if (changed) for (let i = 0; i < steps.length; i++) steps[i]();
      ready = true;
      return pose;
    },
    dispose() { readers.length = steps.length = 0; }
  };
}
