import {BufferAttribute, BufferGeometry} from './geometry_buffers.js';

// Geodesic subdivision on a triangular lattice. Walk strips from one
// corner to the opposite edge, then project the samples to the sphere.
const lerp = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const bearing = ([x, , z]) => Math.atan2(z, -x);

function geodesic(mesh, corners, faces, radius, detail) {
  const n = detail + 1, count = faces.length * 3 * n * n;
  const xyz = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  let cursor = 0;
  function emit(a, b, c) {
    const center = bearing([a[0] + b[0] + c[0], 0, a[2] + b[2] + c[2]]);
    const points = [a, b, c];
    const wrap = points.map(p => {
      if (p[0] === 0 && p[2] === 0) return .5 + center / (2 * Math.PI);
      const u = .5 + bearing(p) / (2 * Math.PI);
      return u === 1 && center < 0 ? 0 : u;
    });
    const seam = Math.max(...wrap) > .9 && Math.min(...wrap) < .1;
    for (let k = 0; k < 3; k++, cursor++) {
      const p = points[k];
      xyz.set(p, cursor * 3);
      uv[cursor * 2] = wrap[k] + Number(seam && wrap[k] < .2);
      uv[cursor * 2 + 1] = .5 + Math.atan2(p[1], Math.sqrt(p[0] * p[0] + p[2] * p[2])) / Math.PI;
    }
  }
  for (const face of faces) {
    const [a, b, c] = face.map(i => corners[i]);
    let prior;
    for (let i = 0; i <= n; i++) {
      const left = lerp(c, b, i / n), right = lerp(a, b, i / n);
      const strip = [];
      for (let j = 0; j <= n - i; j++) {
        const p = i === n ? left : lerp(left, right, j / (n - i));
        const inv = 1 / Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
        strip.push(p.map(v => v * inv * radius));
      }
      if (prior) for (let j = 0; j < strip.length; j++) {
        emit(prior[j + 1], strip[j], prior[j]);
        if (j + 1 < strip.length) emit(prior[j + 1], strip[j + 1], strip[j]);
      }
      prior = strip;
    }
  }
  mesh.parameters = {radius, detail};
  mesh.setAttribute('position', new BufferAttribute(xyz, 3));
  mesh.setAttribute('normal', new BufferAttribute(xyz.slice(), 3));
  mesh.setAttribute('uv', new BufferAttribute(uv, 2));
  if (detail === 0) mesh.computeVertexNormals();
  else mesh.normalizeNormals();
}

export class OctahedronGeometry extends BufferGeometry {
  constructor(radius = 1, detail = 0) {
    super();
    this.type = 'OctahedronGeometry';
    const corners = [[0,1,0], [0,0,1], [1,0,0], [0,-1,0], [0,0,-1], [-1,0,0]];
    const faces = [[0,1,2], [1,3,2], [3,4,2], [4,0,2], [0,4,5], [4,3,5], [3,1,5], [1,0,5]];
    geodesic(this, corners, faces, radius, detail);
  }
}

const g = (1 + Math.sqrt(5)) / 2;
const corners = [[-g,0,1], [0,1,g], [-1,g,0], [1,g,0], [0,1,-g], [-g,0,-1],
  [g,0,1], [0,-1,g], [-1,-g,0], [0,-1,-g], [g,0,-1], [1,-g,0]];
const faces = [[0,1,2], [1,3,2], [3,4,2], [4,5,2], [5,0,2],
  [1,6,3], [0,7,1], [5,8,0], [4,9,5], [3,10,4],
  [6,7,11], [7,8,11], [8,9,11], [9,10,11], [10,6,11],
  [6,1,7], [7,0,8], [8,5,9], [9,4,10], [10,3,6]];

export class IcosahedronGeometry extends BufferGeometry {
  constructor(radius = 1, detail = 0) {
    super();
    this.type = 'IcosahedronGeometry';
    geodesic(this, corners, faces, radius, detail);
  }
}

// A welded, smooth sphere for untextured surfaces. All incident triangles
// share one vertex, even at the poles. No UV seam or tangent frame is needed.
export class IcosphereGeometry extends BufferGeometry {
  constructor(radius = 1, subdivisions = 2) {
    super();
    if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('Expected a positive finite radius');
    if (!Number.isInteger(subdivisions) || subdivisions < 0 || subdivisions > 8) {
      throw new RangeError('Expected 0 to 8 subdivision levels');
    }
    this.type = 'IcosphereGeometry';
    this.parameters = {radius, subdivisions};
    const count = 10 * 4 ** subdivisions + 2;
    const unit = new Float32Array(3 * count);
    let vertex = 0;
    function add(x, y, z) {
      const inv = 1 / Math.sqrt(x * x + y * y + z * z);
      unit[3 * vertex] = x * inv;
      unit[3 * vertex + 1] = y * inv;
      unit[3 * vertex + 2] = z * inv;
      return vertex++;
    }
    for (const p of corners) add(...p);
    let index = new Uint16Array(faces.flat());
    const edges = new Map();
    function midpoint(i, j) {
      const key = Math.min(i, j) * count + Math.max(i, j);
      const existing = edges.get(key);
      if (existing !== undefined) return existing;
      const a = 3 * i, b = 3 * j;
      const id = add(unit[a] + unit[b], unit[a + 1] + unit[b + 1], unit[a + 2] + unit[b + 2]);
      edges.set(key, id);
      return id;
    }
    for (let level = 0; level < subdivisions; level++) {
      const next = count > 65535 ? new Uint32Array(index.length * 4) : new Uint16Array(index.length * 4);
      edges.clear();
      for (let i = 0; i < index.length; i += 3) {
        const a = index[i], b = index[i + 1], c = index[i + 2];
        const ab = midpoint(a,b), bc = midpoint(b,c), ca = midpoint(c,a);
        next.set([a,ab,ca, ab,b,bc, ca,bc,c, ab,bc,ca], i * 4);
      }
      index = next;
    }
    const positions = unit.slice();
    if (radius !== 1) for (let i = 0; i < positions.length; i++) positions[i] *= radius;
    this.setAttribute('position', new BufferAttribute(positions, 3));
    this.setAttribute('normal', new BufferAttribute(unit, 3));
    this.setIndex(index);
  }
}
