import { BufferGeometry, Float32BufferAttribute } from './geometry.js';

const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const same = (a, b) => a.x === b.x && a.y === b.y;

function area(points) {
  let sum = 0;
  for (let i = 0, prev = points.at(-1); i < points.length; prev = points[i++]) {
    sum += prev.x * points[i].y - points[i].x * prev.y;
  }
  return sum * .5;
}

function insideTriangle(a, b, c, p) {
  return orient(a, b, p) >= 0 && orient(b, c, p) >= 0 && orient(c, a, p) >= 0;
}

function isEar(order, i, points) {
  const n = order.length;
  const a = points[order[(i + n - 1) % n]], b = points[order[i]], c = points[order[(i + 1) % n]];
  if (orient(a, b, c) <= 0) return false;
  const left = Math.min(a.x, b.x, c.x), right = Math.max(a.x, b.x, c.x);
  const bottom = Math.min(a.y, b.y, c.y), top = Math.max(a.y, b.y, c.y);
  // Only a concave corner can intrude into this candidate triangle.
  for (let j = 0; j < n; j++) {
    const p = points[order[j]];
    if (p === a || p === b || p === c || p.x < left || p.x > right || p.y < bottom || p.y > top) continue;
    if (insideTriangle(a, b, c, p) && orient(points[order[(j + n - 1) % n]], p, points[order[(j + 1) % n]]) <= 0) return false;
  }
  return true;
}

// Cast a ray from the westernmost hole vertex. The nearest boundary
// crossing and its western endpoint form a visibility wedge. If another
// corner intrudes into that wedge, prefer the shallowest visible bridge.
function bridge(order, points, west) {
  const h = points[west];
  let at = -1, hit = -Infinity;
  for (let i = 0; i < order.length; i++) {
    const j = (i + 1) % order.length, a = points[order[i]], b = points[order[j]];
    if (a.y < h.y || b.y > h.y || b.y === a.y) continue;
    const x = a.x + (b.x - a.x) * ((h.y - a.y) / (b.y - a.y));
    if (x <= h.x && x > hit) {
      hit = x;
      at = a.x < b.x ? i : j;
    }
  }
  if (at < 0 || hit === h.x) return at;
  const pivot = points[order[at]], crossing = {x: hit, y: h.y};
  let slope = Infinity;
  for (let i = 0; i < order.length; i++) {
    const v = points[order[i]];
    if (v.x <= pivot.x || v.x >= h.x) continue;
    const inside = pivot.y >= h.y ? insideTriangle(crossing, h, pivot, v) : insideTriangle(h, crossing, pivot, v);
    if (!inside) continue;
    const before = points[order[(i + order.length - 1) % order.length]], after = points[order[(i + 1) % order.length]];
    const incoming = orient(before, v, h) >= 0, outgoing = orient(v, after, h) >= 0;
    if (orient(before, v, after) > 0 ? !(incoming && outgoing) : !(incoming || outgoing)) continue;
    const grade = Math.abs(v.y - h.y) / (h.x - v.x);
    if (grade < slope || (grade === slope && v.x > points[order[at]].x)) { at = i; slope = grade; }
  }
  return at;
}

function triangulateShape(contour, holes = []) {
  const points = [];
  function ring(loop, positive) {
    if (loop.length > 1 && same(loop[0], loop.at(-1))) loop.pop();
    const indices = loop.map(p => points.push(p) - 1);
    if ((area(loop) > 0) !== positive) indices.reverse();
    return indices;
  }
  const order = ring(contour, true);
  if (order.length < 3) return [];
  let cursor = order.length - 1;
  const cuts = [];
  for (const hole of holes) {
    const loop = ring(hole, false);
    if (loop.length < 3) continue;
    let left = 0;
    for (let i = 1; i < loop.length; i++) {
      const a = points[loop[i]], b = points[loop[left]];
      if (a.x < b.x || (a.x === b.x && a.y < b.y)) left = i;
    }
    cuts.push(loop.slice(left).concat(loop.slice(0, left)));
  }
  cuts.sort((a, b) => points[a[0]].x - points[b[0]].x || points[a[0]].y - points[b[0]].y);
  for (const loop of cuts) {
    const at = bridge(order, points, loop[0]);
    if (at < 0) continue;
    order.splice(at + 1, 0, ...loop, loop[0], order[at]);
    cursor = at + 1;
  }
  const triangles = [];
  let skipped = 0;
  while (order.length > 2) {
    const n = order.length;
    if (isEar(order, cursor, points)) {
      triangles.push([order[(cursor + n - 1) % n], order[cursor], order[(cursor + 1) % n]]);
      order.splice(cursor, 1);
      cursor = (cursor + 1) % order.length;
      skipped = 0;
    } else if (++skipped < n) cursor = (cursor + 1) % n;
    else {
      // Collinear runs left by an outline tracer can block the final ears.
      const flat = order.findIndex((id, i) =>
        orient(points[order[(i + n - 1) % n]], points[id], points[order[(i + 1) % n]]) === 0);
      if (flat < 0) break;
      order.splice(flat, 1);
      cursor = flat % order.length;
      skipped = 0;
    }
  }
  return triangles;
}

export const ShapeUtils = {area, isClockWise: points => area(points) < 0, triangulateShape};

function contours(shape, divisions, merge = false) {
  const {shape: outer, holes} = shape.extractPoints(divisions);
  const loops = [outer, ...holes];
  for (const [i, loop] of loops.entries()) {
    if ((area(loop) < 0) !== (i === 0)) loop.reverse();
    if (merge) {
      // Retain the closing sample as the first side-wall seam.
      if (loop.length > 1 && loop[0].distanceToSquared(loop.at(-1)) < 1e-20) loop.shift();
      for (let j = loop.length - 1; j > 0; j--) {
        if (loop[j].distanceToSquared(loop[j - 1]) < 1e-20) loop.splice(j, 1);
      }
    }
  }
  const faces = triangulateShape(outer, holes);
  return { faces, loops, points: loops.flat() };
}

export class ShapeGeometry extends BufferGeometry {
  constructor(shapes, curveSegments = 12) {
    super();
    this.type = 'ShapeGeometry';
    this.parameters = {shapes, curveSegments};
    const positions = [], normals = [], uv = [], index = [];
    const list = Array.isArray(shapes) ? shapes : [shapes];
    for (const [i, shape] of list.entries()) {
      const {faces, points} = contours(shape, curveSegments);
      const start = index.length, offset = positions.length / 3;
      for (const {x, y} of points) {
        positions.push(x, y, 0);
        normals.push(0, 0, 1);
        uv.push(x, y);
      }
      for (const [a, b, c] of faces) index.push(offset + a, offset + b, offset + c);
      if (Array.isArray(shapes)) this.addGroup(start, index.length - start, i);
    }
    this.setIndex(index);
    this.setAttribute('position', new Float32BufferAttribute(positions, 3));
    this.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    this.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  }
}

// Intersect adjacent unit-offset lines. Limit sharp joins so an acute
// corner cannot stretch the bevel arbitrarily far outside the silhouette.
function miter(a, b, c) {
  const ax = b.x - a.x, ay = b.y - a.y, bx = c.x - b.x, by = c.y - b.y;
  const la = Math.sqrt(ax*ax + ay*ay), lb = Math.sqrt(bx*bx + by*by);
  const det = ax * by - ay * bx;
  if (Math.abs(det) <= Number.EPSILON) {
    if (ax * bx + ay * by >= 0) return [-ay / la, ax / la];
    return [Math.SQRT2 * ax / la, Math.SQRT2 * ay / la];
  }
  const startX = a.x - ay / la, startY = a.y + ax / la;
  const endX = c.x - by / lb, endY = c.y + bx / lb;
  const along = ((endX - startX) * by - (endY - startY) * bx) / det;
  const x = startX + along * ax - b.x, y = startY + along * ay - b.y;
  const scale = Math.max(1, Math.sqrt((x * x + y * y) * .5));
  return [x / scale, y / scale];
}

export class ExtrudeGeometry extends BufferGeometry {
  constructor(shapes, options = {}) {
    super();
    this.type = 'ExtrudeGeometry';
    this.parameters = {shapes, options};
    const {depth = 1, steps = 1, curveSegments = 12, bevelEnabled = true,
      bevelThickness = .2, bevelSize = bevelThickness - .1, bevelOffset = 0, bevelSegments = 3} = options;
    const bevel = bevelEnabled ? bevelSegments : 0;
    const positions = [], uv = [];
    const append = (point, cap, horizontal) => {
      positions.push(point[0], point[1], point[2]);
      if (cap) uv.push(point[0], point[1]);
      else uv.push(point[horizontal ? 0 : 1], 1 - point[2]);
    };
    for (const shape of Array.isArray(shapes) ? shapes : [shapes]) {
      const {faces, loops, points} = contours(shape, curveSegments, true);
      const offsets = [];
      for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
          offsets.push(miter(loop[(i + loop.length - 1) % loop.length], loop[i], loop[(i + 1) % loop.length]));
        }
      }
      const layers = [];
      function layer(z, distance) {
        layers.push(points.map((point, i) => [point.x + distance * offsets[i][0], point.y + distance * offsets[i][1], z]));
      }
      for (let j = 0; j < bevel; j++) {
        const a = (j / bevel) * Math.PI / 2;
        layer(-bevelThickness * Math.cos(a), bevelOffset + bevelSize * Math.sin(a));
      }
      for (let j = 0; j <= steps; j++) layer(depth / steps * j, bevelEnabled ? bevelSize + bevelOffset : 0);
      for (let j = bevel - 1; j >= 0; j--) {
        const a = (j / bevel) * Math.PI / 2;
        layer(depth + bevelThickness * Math.cos(a), bevelOffset + bevelSize * Math.sin(a));
      }
      const start = positions.length / 3;
      for (const [a, b, c] of faces) {
        append(layers[0][c], true); append(layers[0][b], true); append(layers[0][a], true);
      }
      const last = layers.at(-1);
      for (const [a, b, c] of faces) {
        append(last[a], true); append(last[b], true); append(last[c], true);
      }
      const side = positions.length / 3;
      this.addGroup(start, side - start, 0);
      let offset = 0;
      for (const loop of loops) {
        for (let i = loop.length - 1; i >= 0; i--) {
          const left = offset + i, right = offset + (i + loop.length - 1) % loop.length;
          for (let j = 1; j < layers.length; j++) {
            const a = layers[j - 1][left], b = layers[j - 1][right], c = layers[j][right], d = layers[j][left];
            const horizontal = Math.abs(a[0] - b[0]) > Math.abs(a[1] - b[1]);
            append(a, false, horizontal); append(b, false, horizontal); append(d, false, horizontal);
            append(b, false, horizontal); append(c, false, horizontal); append(d, false, horizontal);
          }
        }
        offset += loop.length;
      }
      this.addGroup(side, positions.length / 3 - side, 1);
    }
    this.setAttribute('position', new Float32BufferAttribute(positions, 3));
    this.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    this.computeVertexNormals();
  }
}
