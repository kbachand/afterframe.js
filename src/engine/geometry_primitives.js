import {QuadraticBezierCurve3} from './curve_path.js';
import {Vector2, Vector3} from './math.js';
import {BufferAttribute, BufferGeometry} from './geometry_buffers.js';

const tau = Math.PI * 2;
const segments = n => Math.max(1, Math.floor(n));

// Allocate each GPU array once, including seam duplicates. The three grid
// windings cover planar patches, polar surfaces and profile sweeps.
class Surface {
  constructor(vertices, triangles) {
    this.xyz = new Float32Array(vertices * 3);
    this.n = new Float32Array(vertices * 3);
    this.uv = new Float32Array(vertices * 2);
    this.order = vertices > 65535 ? new Uint32Array(triangles * 3) : new Uint16Array(triangles * 3);
    this.size = this.cursor = 0;
  }
  vertex(x, y, z, nx, ny, nz, u, v) {
    const k = this.size++, i = 3 * k;
    this.xyz[i] = x; this.xyz[i + 1] = y; this.xyz[i + 2] = z;
    this.n[i] = nx; this.n[i + 1] = ny; this.n[i + 2] = nz;
    this.uv[2 * k] = u; this.uv[2 * k + 1] = v;
  }
  triangle(a, b, c) {
    this.order[this.cursor++] = a;
    this.order[this.cursor++] = b;
    this.order[this.cursor++] = c;
  }
  grid(cols, rows, winding = 'flat', first = 0) {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const a = first + y * (cols + 1) + x, b = a + cols + 1;
      if (winding === 'polar') {
        this.triangle(b, a, b + 1);
        this.triangle(a, a + 1, b + 1);
      } else {
        this.triangle(a, b, a + 1);
        if (winding === 'profile') this.triangle(b + 1, a + 1, b);
        else this.triangle(b, b + 1, a + 1);
      }
    }
  }
  attach(geometry, type, parameters) {
    geometry.type = type;
    geometry.parameters = parameters;
    geometry.setIndex(this.order.subarray(0, this.cursor));
    geometry.setAttribute('position', new BufferAttribute(this.xyz, 3));
    if (type === 'LatheGeometry') geometry.setAttribute('uv', new BufferAttribute(this.uv, 2));
    geometry.setAttribute('normal', new BufferAttribute(this.n, 3));
    if (type !== 'LatheGeometry') geometry.setAttribute('uv', new BufferAttribute(this.uv, 2));
  }
}

export class PlaneGeometry extends BufferGeometry {
  constructor(width = 1, height = 1, widthSegments = 1, heightSegments = 1) {
    super();
    const nx = segments(widthSegments), ny = segments(heightSegments);
    const surface = new Surface((nx + 1) * (ny + 1), nx * ny * 2);
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      surface.vertex(i * (width / nx) - width / 2, -(j * (height / ny) - height / 2), 0, 0, 0, 1, i / nx, 1 - j / ny);
    }
    surface.grid(nx, ny);
    surface.attach(this, 'PlaneGeometry', {width, height, widthSegments, heightSegments});
  }
}

export class BoxGeometry extends BufferGeometry {
  constructor(width = 1, height = 1, depth = 1, widthSegments = 1, heightSegments = 1, depthSegments = 1) {
    super();
    const size = [width, height, depth], counts = [widthSegments, heightSegments, depthSegments].map(segments);
    const [a, b, c] = counts;
    const faces = a * b + b * c + c * a;
    const surface = new Surface(2 * (faces + 2 * (a + b + c) + 3), 4 * faces);
    for (let side = 0; side < 6; side++) {
      const axis = Math.floor(side / 2), sign = side % 2 ? -1 : 1;
      const u = axis === 0 ? 2 : 0, v = axis === 1 ? 2 : 1;
      const nx = counts[u], ny = counts[v], first = surface.size;
      const n = [0, 0, 0], p = [0, 0, 0];
      n[axis] = size[axis] * sign > 0 ? 1 : -1;
      p[axis] = sign * size[axis] / 2;
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        p[u] = (i * (size[u] / nx) - size[u] / 2) * (axis === 0 ? -sign : axis === 1 ? 1 : sign);
        p[v] = (j * (size[v] / ny) - size[v] / 2) * (axis === 1 ? sign : -1);
        surface.vertex(p[0], p[1], p[2], n[0], n[1], n[2], i / nx, 1 - j / ny);
      }
      this.addGroup(surface.cursor, nx * ny * 6, side);
      surface.grid(nx, ny, 'flat', first);
    }
    surface.attach(this, 'BoxGeometry', {width, height, depth, widthSegments, heightSegments, depthSegments});
  }
}

export class CylinderGeometry extends BufferGeometry {
  constructor(radiusTop = 1, radiusBottom = 1, height = 1, radialSegments = 32, heightSegments = 1,
    openEnded = false, thetaStart = 0, thetaLength = tau) {
    super();
    const nx = segments(radialSegments), ny = segments(heightSegments), slope = (radiusBottom - radiusTop) / height;
    const caps = openEnded ? 0 : Number(radiusTop > 0) + Number(radiusBottom > 0);
    const triangles = (ny * 2 + caps - Number(radiusTop <= 0) - Number(radiusBottom <= 0)) * nx;
    const surface = new Surface((nx + 1) * (ny + 1) + caps * (2 * nx + 1), triangles);
    for (let j = 0; j <= ny; j++) {
      const v = j / ny, radius = radiusTop + (radiusBottom - radiusTop) * v;
      for (let i = 0; i <= nx; i++) {
        const u = i / nx, angle = thetaStart + thetaLength * u, x = Math.sin(angle), z = Math.cos(angle);
        const inv = 1 / (Math.sqrt(x * x + slope * slope + z * z) || 1);
        surface.vertex(radius * x, height / 2 - v * height, radius * z, x * inv, slope * inv, z * inv, u, 1 - v);
      }
    }
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const a = j * (nx + 1) + i, b = a + nx + 1;
      if (j || radiusTop > 0) surface.triangle(a, b, a + 1);
      if (j < ny - 1 || radiusBottom > 0) surface.triangle(b, b + 1, a + 1);
    }
    this.addGroup(0, surface.cursor);
    if (!openEnded) for (const sign of [1, -1]) {
      const radius = sign > 0 ? radiusTop : radiusBottom;
      if (radius <= 0) continue;
      const first = surface.size, y = height * sign / 2;
      this.addGroup(surface.cursor, 3 * nx, sign > 0 ? 1 : 2);
      for (let i = 0; i < nx; i++) surface.vertex(0, y, 0, 0, sign, 0, .5, .5);
      for (let i = 0; i <= nx; i++) {
        const angle = thetaStart + (i / nx) * thetaLength, x = Math.sin(angle), z = Math.cos(angle);
        surface.vertex(radius * x, y, radius * z, 0, sign, 0, .5 + .5 * z, .5 + .5 * x * sign);
        const a = first + nx + i;
        if (i < nx) surface.triangle(sign > 0 ? a : a + 1, sign > 0 ? a + 1 : a, first + i);
      }
    }
    surface.attach(this, 'CylinderGeometry', {radiusTop, radiusBottom, height, radialSegments, heightSegments,
      openEnded, thetaStart, thetaLength});
  }
}

export class ConeGeometry extends CylinderGeometry {
  constructor(radius = 1, height = 1, radialSegments = 32, heightSegments = 1, openEnded = false, thetaStart = 0, thetaLength = tau) {
    super(0, radius, height, radialSegments, heightSegments, openEnded, thetaStart, thetaLength);
    this.type = 'ConeGeometry';
    this.parameters = {radius, height, radialSegments, heightSegments, openEnded, thetaStart, thetaLength};
  }
}

export class SphereGeometry extends BufferGeometry {
  constructor(radius = 1, widthSegments = 32, heightSegments = 16, phiStart = 0, phiLength = tau, thetaStart = 0, thetaLength = Math.PI) {
    super();
    const nx = Math.max(3, segments(widthSegments)), ny = Math.max(2, segments(heightSegments));
    const north = thetaStart === 0, south = thetaStart + thetaLength >= Math.PI;
    const surface = new Surface((nx + 1) * (ny + 1), (2 * ny - Number(north) - Number(south)) * nx);
    for (let j = 0; j <= ny; j++) {
      const v = j / ny, theta = thetaStart + v * thetaLength;
      const shift = !j && north ? .5 / nx : j === ny && south ? -.5 / nx : 0;
      for (let i = 0; i <= nx; i++) {
        const u = i / nx, phi = phiStart + u * phiLength;
        const x = -radius * Math.cos(phi) * Math.sin(theta), y = radius * Math.cos(theta), z = radius * Math.sin(phi) * Math.sin(theta);
        const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
        surface.vertex(x, y, z, x * inv, y * inv, z * inv, u + shift, 1 - v);
        if (i === nx || j === ny) continue;
        const a = j * (nx + 1) + i, b = a + nx + 1;
        if (j || !north) surface.triangle(a + 1, a, b + 1);
        if (j < ny - 1 || !south) surface.triangle(a, b, b + 1);
      }
    }
    surface.attach(this, 'SphereGeometry', {radius, widthSegments, heightSegments, phiStart, phiLength, thetaStart, thetaLength});
  }
}

export class CircleGeometry extends BufferGeometry {
  constructor(radius = 1, segments = 32, thetaStart = 0, thetaLength = tau) {
    super();
    const n = Math.max(3, Math.floor(segments)), surface = new Surface(n + 2, n);
    surface.vertex(0, 0, 0, 0, 0, 1, .5, .5);
    for (let i = 0; i <= n; i++) {
      const a = thetaStart + i / n * thetaLength, x = radius * Math.cos(a), y = radius * Math.sin(a);
      surface.vertex(x, y, 0, 0, 0, 1, (1 + x / radius) / 2, (1 + y / radius) / 2);
      if (i) surface.triangle(i, i + 1, 0);
    }
    surface.attach(this, 'CircleGeometry', {radius, segments, thetaStart, thetaLength});
  }
}

export class RingGeometry extends BufferGeometry {
  constructor(innerRadius = .5, outerRadius = 1, thetaSegments = 32, phiSegments = 1, thetaStart = 0, thetaLength = tau) {
    super();
    const nx = Math.max(3, segments(thetaSegments)), ny = segments(phiSegments);
    const surface = new Surface((nx + 1) * (ny + 1), 2 * nx * ny);
    let r = innerRadius;
    for (let j = 0; j <= ny; j++, r += (outerRadius - innerRadius) / ny) for (let i = 0; i <= nx; i++) {
      const a = thetaStart + i / nx * thetaLength, x = r * Math.cos(a), y = r * Math.sin(a);
      surface.vertex(x, y, 0, 0, 0, 1, (1 + x / outerRadius) / 2, (1 + y / outerRadius) / 2);
    }
    surface.grid(nx, ny);
    surface.attach(this, 'RingGeometry', {innerRadius, outerRadius, thetaSegments, phiSegments, thetaStart, thetaLength});
  }
}

export class TorusGeometry extends BufferGeometry {
  constructor(radius = 1, tube = .4, radialSegments = 12, tubularSegments = 48, arc = tau, thetaStart = 0, thetaLength = tau) {
    super();
    const nx = segments(tubularSegments), ny = segments(radialSegments);
    const surface = new Surface((nx + 1) * (ny + 1), nx * ny * 2);
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const u = i / nx, v = j / ny, a = u * arc, b = thetaStart + v * thetaLength;
      const r = radius + tube * Math.cos(b), x = r * Math.cos(a), y = r * Math.sin(a), z = tube * Math.sin(b);
      const dx = x - radius * Math.cos(a), dy = y - radius * Math.sin(a);
      const inv = 1 / (Math.sqrt(dx * dx + dy * dy + z * z) || 1);
      surface.vertex(x, y, z, dx * inv, dy * inv, z * inv, u, v);
    }
    surface.grid(nx, ny, 'polar');
    surface.attach(this, 'TorusGeometry', {radius, tube, radialSegments, tubularSegments, arc, thetaStart, thetaLength});
  }
}

export class LatheGeometry extends BufferGeometry {
  constructor(points = [new Vector2(0, -.5), new Vector2(.5, 0), new Vector2(0, .5)], segments = 12, phiStart = 0, phiLength = tau) {
    super();
    const m = points.length, n = Math.max(1, Math.floor(segments)), sweep = Math.max(0, Math.min(tau, phiLength));
    const surface = new Surface((n + 1) * m, 2 * n * (m - 1));
    // Interior normals are perpendicular to the chord between adjacent
    // profile samples. The final endpoint retains its original edge length.
    const profile = points.map((p, j) => {
      const a = points[Math.max(j - 1, 0)], b = points[Math.min(j + 1, m - 1)];
      const x = (p.y - a.y) + (b.y - p.y);
      const y = j === 0 || j === m - 1 ? -(b.x - a.x) : -(p.x - a.x) - (b.x - p.x);
      const inv = j === m - 1 ? 1 : 1 / (Math.sqrt(x * x + y * y) || 1);
      return [x * inv, y * inv];
    });
    for (let i = 0; i <= n; i++) {
      const a = phiStart + i * (1 / n) * sweep, x = Math.sin(a), z = Math.cos(a);
      for (let j = 0; j < m; j++) {
        const p = points[j], [r, y] = profile[j];
        surface.vertex(p.x * x, p.y, p.x * z, r * x, y, r * z, i / n, j / (m - 1));
      }
    }
    surface.grid(m - 1, n, 'profile');
    surface.attach(this, 'LatheGeometry', {points, segments, phiStart, phiLength});
  }
}

function defaultPath() {
  return new QuadraticBezierCurve3(new Vector3(-1, -1, 0), new Vector3(-1, 1, 0), new Vector3(1, 1, 0));
}

export class TubeGeometry extends BufferGeometry {
  constructor(path = defaultPath(), tubularSegments = 64, radius = 1, radialSegments = 8, closed = false) {
    super();
    const n = segments(tubularSegments), m = segments(radialSegments);
    const surface = new Surface((m + 1) * (n + 1), n * m * 2);
    const frame = path.computeFrenetFrames(n, closed);
    Object.assign(this, frame);
    const ring = Array.from({length:m + 1}, (_, j) => [-Math.cos(j / m * tau), Math.sin(j / m * tau)]);
    const normal = new Vector3();
    for (let i = 0; i <= n; i++) {
      const row = closed && i === n ? 0 : i;
      const p = path.getPointAt(row / n), a = frame.normals[row], b = frame.binormals[row];
      for (let j = 0; j <= m; j++) {
        const [x, y] = ring[j];
        normal.set(x * a.x + y * b.x, x * a.y + y * b.y, x * a.z + y * b.z).normalize();
        surface.vertex(p.x + radius * normal.x, p.y + radius * normal.y, p.z + radius * normal.z,
          normal.x, normal.y, normal.z, i / n, j / m);
      }
    }
    surface.grid(m, n);
    surface.attach(this, 'TubeGeometry', {path, tubularSegments, radius, radialSegments, closed});
  }
}

// Project an odd-resolution cube onto an inset box with a spherical offset.
// UV distances include the roll around each edge so paper fibers retain scale.
function rolledUV(side, normal, axis, dimension, radius, positive, invert) {
  const arc = radius * Math.PI / 4;
  const flat = dimension - 2 * radius;
  const projected = Math.sqrt(normal[axis] ** 2 + normal[side] ** 2);
  const angle = Math.acos(Math.min(1, Math.abs(normal[side]) / projected));
  const length = flat + 2 * arc;
  const edge = Math.max(0, (arc - radius * angle) / length);
  const coordinate = positive ? edge : arc / length + flat / length + (arc / length - edge);
  return invert ? 1 - coordinate : coordinate;
}

export class RoundedBoxGeometry extends BoxGeometry {
  constructor(width = 1, height = 1, depth = 1, segments = 2, radius = .1) {
    const divisions = Math.floor(segments) * 2 + 1;
    super(1, 1, 1, divisions, divisions, divisions);
    this.type = 'RoundedBoxGeometry';
    this.parameters = {width, height, depth, segments, radius};
    if (divisions === 1) return;
    this.attributes = this.toNonIndexed().attributes;
    this.index = null;
    const size = [width, height, depth], r = Math.min(radius, width / 2, height / 2, depth / 2);
    const {position, normal, uv} = this.attributes;
    const n = [0, 0, 0], signs = [0, 0, 0], pad = .5 / divisions;
    for (let i = 0; i < position.count; i++) {
      const panel = Math.floor(i / (6 * divisions * divisions));
      const face = Math.floor(panel / 2);
      const horizontal = face === 0 ? 2 : 0, vertical = face === 1 ? 2 : 1;
      for (let d = 0; d < 3; d++) {
        const value = position.array[3 * i + d];
        signs[d] = Math.sign(value);
        n[d] = value - signs[d] * pad;
      }
      const inv = 1 / Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
      for (let d = 0; d < 3; d++) {
        n[d] *= inv;
        position.array[3 * i + d] = signs[d] * (size[d] / 2 - r) + r * n[d];
      }
      normal.setXYZ(i, n[0], n[1], n[2]);
      const u = rolledUV(face, n, horizontal, size[horizontal], r, signs[horizontal] > 0, panel !== 0 && panel !== 5);
      const v = rolledUV(face, n, vertical, size[vertical], r, signs[vertical] > 0, panel !== 2);
      uv.setXY(i, u, v);
    }
  }
}
