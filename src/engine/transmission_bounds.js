import { Matrix4 } from './math.js';
import { MeshPhysicalMaterial } from './appearance.js';

// A glass fragment samples the opaque target at screen UV + normal.xy *
// (1 - 1/ior) * .055. Enclose all eight box corners before padding for
// refraction, UV clamping, rasterization and the bilinear filter footprint.
export function transmissionBounds(glass, camera, width, height, scratch) {
  if (glass.length > 8 || !glass.every(item => item.m.boundTransmission === true)) return null;
  const clip = scratch.captureClip ??= new Matrix4();
  const local = scratch.captureLocal ??= new Matrix4();
  const regions = scratch.captureRegions ??= [];
  clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  for (let i = 0; i < glass.length; i++) {
    const {o, m} = glass[i], box = o.geometry.boundingBox;
    if (!box || !m.isMeshPhysicalMaterial || !o.isMesh || o.isInstancedMesh ||
        m.onBeforeCompile !== MeshPhysicalMaterial.prototype.onBeforeCompile ||
        !Number.isFinite(m.ior)) return null;
    for (const key in m.defines) {
      if ((key !== 'STANDARD' && key !== 'PHYSICAL') || m.defines[key] !== '') return null;
    }
    const e = local.multiplyMatrices(clip, o.matrixWorld).elements;
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (let k = 0; k < 8; k++) {
      const x = (k & 1 ? box.max : box.min).x, y = (k & 2 ? box.max : box.min).y;
      const z = (k & 4 ? box.max : box.min).z;
      const w = e[3]*x + e[7]*y + e[11]*z + e[15];
      // A box crossing the eye plane can project outside its corners.
      if (!(w > 1e-5)) return null;
      const u = (e[0]*x + e[4]*y + e[8]*z + e[12]) / w;
      const v = (e[1]*x + e[5]*y + e[9]*z + e[13]) / w;
      left = Math.min(left, u); right = Math.max(right, u);
      bottom = Math.min(bottom, v); top = Math.max(top, v);
    }
    if (!Number.isFinite(left + right + top + bottom)) return null;
    const pad = .11 * (1 - 1 / Math.max(1, m.ior)) + .002;
    const dx = pad + 4 / width, dy = pad + 4 / height;
    const region = regions[i] ??= new Float64Array(16);
    const a = clip.elements;
    for (let j = 0; j < 16; j += 4) {
      region[j]    =  a[j]   - (left - dx) * a[j+3];
      region[j+1]  = -a[j]   + (right + dx) * a[j+3];
      region[j+2]  =  a[j+1] - (bottom - dy) * a[j+3];
      region[j+3]  = -a[j+1] + (top + dy) * a[j+3];
    }
  }
  regions.length = glass.length;
  return regions;
}

// Explicit local bounds for opaque meshes that move or deform. These
// belong only to the transmission capture. Disabling ordinary frustum
// culling does not force the camera or shadow passes to use this box.
const boxes = new WeakMap();

export function setTransmissionBox(mesh, box) {
  if (!mesh?.isMesh || mesh.isInstancedMesh) return false;
  const {geometry, material} = mesh, position = geometry?.attributes?.position;
  const min = box?.min, max = box?.max;
  if (!position || !material || Array.isArray(material) || !min || !max ||
      !(min.x <= max.x && min.y <= max.y && min.z <= max.z) ||
      !Number.isFinite(min.x + min.y + min.z + max.x + max.y + max.z)) {
    boxes.delete(mesh);
    return false;
  }
  let state = boxes.get(mesh);
  if (!state) { state = {}; boxes.set(mesh, state); }
  state.geometry = geometry; state.material = material; state.shader = material.version;
  state.position = position; state.array = position.array; state.version = position.version;
  state.x0 = min.x; state.x1 = max.x;
  state.y0 = min.y; state.y1 = max.y;
  state.z0 = min.z; state.z1 = max.z;
  return true;
}

function boxIntersects(o, box, regions) {
  const {position} = box, e = o.matrixWorld.elements;
  if (o.isInstancedMesh || o.geometry !== box.geometry || o.material !== box.material ||
      o.material.version !== box.shader || o.geometry.attributes.position !== position ||
      position.version !== box.version || position.array !== box.array ||
      e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) return true;
  // Pull each plane into local space and use the most positive corner.
  // No projection division, even when an edge crosses the eye plane.
  next: for (let i = 0; i < regions.length; i++) {
    const p = regions[i];
    for (let j = 0; j < 4; j++) {
      const a = p[j], b = p[j+4], c = p[j+8];
      const u = a*e[0] + b*e[1] + c*e[2], v = a*e[4] + b*e[5] + c*e[6];
      const w = a*e[8] + b*e[9] + c*e[10], d = a*e[12] + b*e[13] + c*e[14] + p[j+12];
      const distance = d + u*(u < 0 ? box.x0 : box.x1) + v*(v < 0 ? box.y0 : box.y1) +
        w*(w < 0 ? box.z0 : box.z1);
      if (distance < 0 && Number.isFinite(distance)) continue next;
    }
    return true;
  }
  return false;
}

function intersects(o, regions) {
  const box = boxes.get(o);
  if (box && !boxIntersects(o, box, regions)) return false;
  if (!o.frustumCulled || !o.isMesh) return true;
  const sphere = (o.isInstancedMesh ? o : o.geometry).boundingSphere;
  const e = o.matrixWorld.elements;
  if (!sphere || !(sphere.radius >= 0) || e[3] || e[7] || e[11] || e[15] !== 1) return true;
  const {x,y,z} = sphere.center;
  const cx = e[0]*x + e[4]*y + e[8]*z + e[12];
  const cy = e[1]*x + e[5]*y + e[9]*z + e[13];
  const cz = e[2]*x + e[6]*y + e[10]*z + e[14];
  const radius2 = sphere.radius * sphere.radius;
  // Pull each plane normal back into local space. This keeps the radius
  // conservative under nonuniform scaling, mirrored transforms and shear.
  next: for (let i = 0; i < regions.length; i++) {
    const p = regions[i];
    for (let j = 0; j < 4; j++) {
      const a = p[j], b = p[j+4], c = p[j+8];
      const d = a*cx + b*cy + c*cz + p[j+12];
      if (d >= 0) continue;
      const u = a*e[0] + b*e[1] + c*e[2], v = a*e[4] + b*e[5] + c*e[6];
      const w = a*e[8] + b*e[9] + c*e[10];
      if (d*d > radius2*(u*u + v*v + w*w)) continue next;
    }
    return true;
  }
  return false;
}

// Keep a partial run intact so that the main pass sees the same slots,
// index ranges, transforms and depth order as the capture.
export function neededForTransmission(regions, items, start, count) {
  for (let i = start; i < start + count; i++) {
    if (intersects(items[i].o, regions)) return true;
  }
  return false;
}
