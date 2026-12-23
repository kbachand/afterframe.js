import { Vector2, Vector3 } from './math.js';

const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const angle = (a, b) => Math.acos(clamp(a.dot(b), -1, 1));

// Rotate in the plane orthogonal to a unit axis, using Rodrigues' formula.
function turn(v, axis, radians) {
  const { x, y, z } = axis, c = Math.cos(radians), s = Math.sin(radians), h = 1 - c;
  // Include the zero translation from a homogeneous rotation. This also
  // preserves the sign of zero in archived, axis-aligned tube normals.
  return v.set(
    (c + x*h*x)*v.x + (x*h*y - s*z)*v.y + (x*h*z + s*y)*v.z + 0,
    (x*h*y + s*z)*v.x + (c + y*h*y)*v.y + (y*h*z - s*x)*v.z + 0,
    (x*h*z - s*y)*v.x + (y*h*z + s*x)*v.y + (c + z*h*z)*v.z + 0
  );
}

export class Curve {
  constructor() {
    this.type = this.constructor.name;
    this.arcLengthDivisions = 200;
    this.needsUpdate = false;
  }
  getPointAt(u, out) { return this.getPoint(this.getUtoTmapping(u), out); }
  getPoints(n = 5) { return Array.from({ length: n + 1 }, (_, i) => this.getPoint(i / n)); }
  getSpacedPoints(n = 5) { return Array.from({ length: n + 1 }, (_, i) => this.getPointAt(i / n)); }
  getLengths(n = this.arcLengthDivisions) {
    if (!this.needsUpdate && this.cacheArcLengths?.length === n + 1) return this.cacheArcLengths;
    const distances = [0];
    let last = this.getPoint(0);
    for (let i = 1; i <= n; i++) {
      const next = this.getPoint(i / n);
      distances.push(distances[i - 1] + last.distanceTo(next));
      last = next;
    }
    this.needsUpdate = false;
    return this.cacheArcLengths = distances;
  }
  getLength() { return this.getLengths().at(-1); }
  updateArcLengths() { this.needsUpdate = true; this.getLengths(); }
  getUtoTmapping(u, distance) {
    const lengths = this.getLengths(), steps = lengths.length - 1;
    const seek = distance ?? (u * lengths[steps]);
    if (seek <= 0) return 0;
    if (seek >= lengths[steps]) return 1;
    let a = 0, b = steps;
    while (b - a > 1) {
      const mid = (a + b) >>> 1;
      if (lengths[mid] > seek) b = mid;
      else a = mid;
    }
    return (a + (seek - lengths[a]) / (lengths[b] - lengths[a])) / steps;
  }
  getTangent(t, out) {
    const a = this.getPoint(Math.max(0, t - .0001));
    const b = this.getPoint(Math.min(1, t + .0001));
    return (out ? out.copy(b) : b).sub(a).normalize();
  }
  getTangentAt(u, out) { return this.getTangent(this.getUtoTmapping(u), out); }

  // Minimal rotation between neighboring tangents avoids sudden twists at
  // inflection points. For a loop distribute the closing roll over its length.
  computeFrenetFrames(segments, closed = false) {
    const tangents = Array.from({ length: segments + 1 }, (_, i) => this.getTangentAt(i / segments, new Vector3()));
    const t = tangents[0], x = Math.abs(t.x), y = Math.abs(t.y), z = Math.abs(t.z);
    const axis = z <= x && z <= y ? new Vector3(0, 0, 1) : y <= x ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const spin = new Vector3().crossVectors(t, axis).normalize();
    const normals = [new Vector3().crossVectors(t, spin)], binormals = [];
    for (let i = 1; i <= segments; i++) {
      const prev = tangents[i - 1], next = tangents[i];
      spin.crossVectors(prev, next);
      const n = normals[i - 1].clone();
      if (spin.length() > Number.EPSILON) turn(n, spin.normalize(), angle(prev, next));
      normals.push(n);
    }
    if (closed) {
      const end = normals[segments];
      const direction = t.dot(spin.crossVectors(normals[0], end)) > 0 ? -1 : 1;
      const step = direction * angle(normals[0], end) / segments;
      for (let i = 1; i <= segments; i++) turn(normals[i], tangents[i], step * i);
    }
    for (let i = 0; i <= segments; i++) binormals.push(new Vector3().crossVectors(tangents[i], normals[i]));
    return { tangents, normals, binormals };
  }
}

function hermite(a, b, da, db, u) {
  const square = u * u;
  const quadratic = -3 * a + 3 * b - 2 * da - db;
  const cubic = 2 * a - 2 * b + da + db;
  return a + da * u + quadratic * square + cubic * (square * u);
}

function interpolate(p, a, b, q, u, tension, h, k, l) {
  if (tension !== undefined) return hermite(a, b, tension * (b - p), tension * (q - a), u);
  // The two endpoint velocities use the adjacent chord times. Rescale
  // them from knot space to a local unit segment before interpolation.
  const delta = (b - a) / k;
  const da = ((a - p) / h - (b - p) / (h + k) + delta) * k;
  const db = (delta - (q - a) / (k + l) + (q - b) / l) * k;
  return hermite(a, b, da, db, u);
}

export class CatmullRomCurve3 extends Curve {
  constructor(points = [], closed = false, curveType = 'centripetal', tension = .5) {
    super();
    this.isCatmullRomCurve3 = true;
    Object.assign(this, { points, closed, curveType, tension });
    this._endpoint = new Vector3();
  }
  clone() {
    const curve = new CatmullRomCurve3(this.points.map(point => point.clone()), this.closed, this.curveType, this.tension);
    curve.arcLengthDivisions = this.arcLengthDivisions;
    return curve;
  }
  getPoint(t, out = new Vector3()) {
    const { points, closed, curveType } = this, n = points.length;
    if (n < 2) return n ? out.copy(points[0]) : out.set(0, 0, 0);
    const f = t * (closed ? n : n - 1);
    let i = Math.floor(f), u = f - i;
    if (closed) i = (i % n + n) % n;
    else if (i === n - 1) { i--; u = 1; }
    const a = points[i], b = points[(i + 1) % n];
    // Open polylines extrapolate a virtual point along the end chord.
    // A two-point recipe historically uses the far extension at both ends.
    const p = closed || i > 0 ? points[(i + n - 1) % n] : this._endpoint.copy(a).multiplyScalar(2).sub(b);
    const q = closed || i + 2 < n ? points[(i + 2) % n] : this._endpoint.copy(b).multiplyScalar(2).sub(a);
    let h, k, l, tension;
    if (curveType === 'catmullrom') tension = this.tension;
    else {
      const exponent = curveType === 'chordal' ? .5 : .25;
      h = Math.pow(p.distanceToSquared(a), exponent);
      k = Math.pow(a.distanceToSquared(b), exponent);
      l = Math.pow(b.distanceToSquared(q), exponent);
      if (k < .0001) k = 1;
      if (h < .0001) h = k;
      if (l < .0001) l = k;
    }
    return out.set(interpolate(p.x, a.x, b.x, q.x, u, tension, h, k, l),
      interpolate(p.y, a.y, b.y, q.y, u, tension, h, k, l),
      interpolate(p.z, a.z, b.z, q.z, u, tension, h, k, l));
  }
}

export class SplineCurve extends Curve {
  constructor(points = []) { super(); this.points = points; this.isSplineCurve = true; }
  getPoint(t, out = new Vector2()) {
    const pts = this.points, last = pts.length - 1;
    const f = t * last, i = Math.floor(f), u = f - i;
    const p = pts[Math.max(0, i - 1)], a = pts[i], b = pts[Math.min(last, i + 1)], q = pts[Math.min(last, i + 2)];
    return out.set(planar(p.x, a.x, b.x, q.x, u), planar(p.y, a.y, b.y, q.y, u));
  }
}

// Profile sampling accumulates polynomial terms in descending degree.
function planar(p, a, b, q, t) {
  const da = .5 * (b - p), db = .5 * (q - a), tt = t * t;
  return (2*a - 2*b + da + db)*(tt*t) + (3*b - 3*a - 2*da - db)*tt + da*t + a;
}

class Segment extends Curve {
  constructor(a, b) { super(); this.v1 = a; this.v2 = b; }
  getPoint(t, out = this.v1.clone()) {
    if (t === 1) return out.copy(this.v2);
    return out.copy(this.v2).sub(this.v1).multiplyScalar(t).add(this.v1);
  }
  getPointAt(t, out) { return this.getPoint(t, out); }
  getTangent(t, out = this.v1.clone()) { return out.copy(this.v2).sub(this.v1).normalize(); }
}

export class LineCurve3 extends Segment {
  constructor(a = new Vector3(), b = new Vector3()) { super(a, b); this.isLineCurve3 = true; }
}

const cubic = (a, b, c, d, t, s) => s*s*s*a + 3*s*s*t*b + 3*s*t*t*c + t*t*t*d;
const quadratic = (a, b, c, t, s) => s*s*a + 2*s*t*b + t*t*c;

class Bezier extends Curve {
  constructor(a, b, c, d) { super(); this.v0 = a; this.v1 = b; this.v2 = c; this.v3 = d; }
  getPoint(t, out = this.v0.clone()) {
    const {v0: a, v1: b, v2: c, v3: d} = this, s = 1 - t;
    if (d) {
      return out.set(cubic(a.x, b.x, c.x, d.x, t, s), cubic(a.y, b.y, c.y, d.y, t, s),
        a.z === undefined ? undefined : cubic(a.z, b.z, c.z, d.z, t, s));
    }
    return out.set(quadratic(a.x, b.x, c.x, t, s), quadratic(a.y, b.y, c.y, t, s),
      a.z === undefined ? undefined : quadratic(a.z, b.z, c.z, t, s));
  }
}

export class CubicBezierCurve3 extends Bezier {
  constructor(a = new Vector3(), b = new Vector3(), c = new Vector3(), d = new Vector3()) {
    super(a, b, c, d); this.isCubicBezierCurve3 = true;
  }
}

export class QuadraticBezierCurve3 extends Bezier {
  constructor(a = new Vector3(), b = new Vector3(), c = new Vector3()) {
    super(a, b, c); this.isQuadraticBezierCurve3 = true;
  }
}

class Arc extends Curve {
  constructor(cx, cy, r, start, end, clockwise) {
    super();
    const tau = 2 * Math.PI;
    let delta = end - start;
    if (Math.abs(delta) >= tau) delta = clockwise ? -tau : tau;
    else if (clockwise && delta > 0) delta -= tau;
    else if (!clockwise && delta < 0) delta += tau;
    Object.assign(this, { cx, cy, r, start, delta });
  }
  getPoint(t, out = new Vector2()) {
    const a = this.start + t * this.delta;
    return out.set(this.cx + this.r * Math.cos(a), this.cy + this.r * Math.sin(a));
  }
}

export class CurvePath extends Curve {
  constructor() { super(); this.curves = []; this.autoClose = false; }
  add(curve) { this.curves.push(curve); this.cacheLengths = null; this.needsUpdate = true; return this; }
  closePath() {
    if (!this.curves.length) return this;
    const first = this.curves[0].getPoint(0), last = this.curves.at(-1).getPoint(1);
    if (!first.equals(last)) this.add(new Segment(last, first));
    return this;
  }
  getCurveLengths() {
    if (this.cacheLengths?.length === this.curves.length) return this.cacheLengths;
    let s = 0;
    return this.cacheLengths = this.curves.map(curve => s += curve.getLength());
  }
  updateArcLengths() { this.cacheLengths = null; this.needsUpdate = true; this.getCurveLengths(); }
  getLength() { return this.getCurveLengths().at(-1) ?? 0; }
  getPoint(t, out) {
    const ends = this.getCurveLengths(), d = t * this.getLength();
    for (let i = 0; i < ends.length; i++) {
      if (d > ends[i]) continue;
      const curve = this.curves[i], size = curve.getLength();
      return curve.getPointAt(size ? 1 - (ends[i] - d) / size : 0, out);
    }
    return null;
  }
  getSpacedPoints(n = 40) {
    const points = Array.from({length: n + 1}, (_, i) => this.getPoint(i / n));
    if (this.autoClose) points.push(points[0]);
    return points;
  }
  getPoints(n = 12) {
    const points = [];
    for (const curve of this.curves) {
      const divisions = curve instanceof Segment ? 1 : curve instanceof Arc ? n * 2 :
        curve instanceof SplineCurve ? n * curve.points.length : n;
      for (const p of curve.getPoints(divisions)) {
        if (!points.length || !p.equals(points.at(-1))) points.push(p);
      }
    }
    if (this.autoClose && points.length && !points[0].equals(points.at(-1))) points.push(points[0]);
    return points;
  }
}

export class Path extends CurvePath {
  constructor(points) {
    super();
    this.currentPoint = new Vector2();
    if (points?.length) this.setFromPoints(points);
  }
  setFromPoints(points) {
    this.currentPoint.copy(points[0]);
    for (let i = 1; i < points.length; i++) this.lineTo(points[i].x, points[i].y);
    return this;
  }
  moveTo(x, y) { this.currentPoint.set(x, y); return this; }
  lineTo(x, y) {
    this.add(new Segment(this.currentPoint.clone(), new Vector2(x, y)));
    return this.moveTo(x, y);
  }
  quadraticCurveTo(cx, cy, x, y) {
    this.add(new Bezier(this.currentPoint.clone(), new Vector2(cx, cy), new Vector2(x, y)));
    return this.moveTo(x, y);
  }
  bezierCurveTo(ax, ay, bx, by, x, y) {
    this.add(new Bezier(this.currentPoint.clone(), new Vector2(ax, ay), new Vector2(bx, by), new Vector2(x, y)));
    return this.moveTo(x, y);
  }
  absarc(x, y, r, start, end, clockwise = false) {
    const arc = new Arc(x, y, r, start, end, clockwise), p = arc.getPoint(0);
    if (this.curves.length && !p.equals(this.currentPoint)) this.lineTo(p.x, p.y);
    this.add(arc);
    arc.getPoint(1, this.currentPoint);
    return this;
  }
}

export class Shape extends Path {
  constructor(points) { super(points); this.holes = []; }
  getPointsHoles(divisions) { return this.holes.map(hole => hole.getPoints(divisions)); }
  extractPoints(divisions) { return {shape: this.getPoints(divisions), holes: this.getPointsHoles(divisions)}; }
}
