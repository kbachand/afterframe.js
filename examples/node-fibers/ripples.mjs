import {Color, Vector3} from '../../src/engine/index.js';

// Compose a bounded travelling wave over the freshly sampled fiber pose.
// Pulses live in table coordinates so they rotate with the touched lamp.
export function createRipples(camera, table, globes, cups, pools, size) {
  const count = size * size, point = new Vector3();
  const white = new Color(0xffffff);
  for (const item of [globes, pools]) item.setColorAt(0, white);
  let active = false;
  const colors = [[.035,.92,.72], [1,.45,.068], [.94,.105,.34], [.39,.19,1]];
  const waves = Array.from({length:6}, () => ({start:-Infinity}));
  let sequence, write = 0, tone = 0, end = -Infinity, last = -1;
  function world(i) {
    const j = i * 16 + 12, p = globes.instanceMatrix.array;
    return point.set(p[j], p[j + 1], p[j + 2]).applyMatrix4(table.matrixWorld);
  }
  function pick(input) {
    camera.updateMatrixWorld();
    let near = Infinity, hit = 0;
    for (let i = 0; i < count; i++) {
      const p = world(i).project(camera);
      const dx = (p.x - input.x * 2 + 1) * camera.right;
      const dy = (p.y + input.y * 2 - 1) * camera.top;
      const d = dx * dx + dy * dy;
      if (d < near) { near = d; hit = i; }
    }
    return hit;
  }
  function upload(buffer) {
    // The base fiber may have queued narrower ranges in the same draw.
    buffer.clearUpdateRanges();
    buffer.needsUpdate = true;
  }
  function apply(input, now, playing) {
    const fresh = input && input.seq !== sequence;
    if (!fresh && now >= end && !active) return;
    table.updateMatrixWorld();
    if (fresh) {
      sequence = input.seq;
      const hit = pick(input);
      if (!input.drag || tone < 0) tone = (tone + 1) % colors.length;
      if (!playing) for (const wave of waves) wave.start = -Infinity;
      if (!input.drag || hit !== last || !playing || now >= end) {
        const wave = waves[write];
        wave.x = hit % size;
        wave.z = Math.floor(hit / size);
        wave.tint = colors[tone];
        wave.start = now - (playing ? 0 : 210);
        wave.strength = input.drag ? .78 : 1;
        end = wave.start + 1850;
        write = (write + 1) % waves.length;
        last = hit;
      }
    }
    active = now < end;
    if (!active) {
      for (const mesh of [globes,pools]) {
        mesh.instanceColor.array.fill(1);
        upload(mesh.instanceColor);
      }
      return;
    }
    const body = globes.instanceMatrix.array, feet = cups.instanceMatrix.array;
    const tint = globes.instanceColor.array, floor = pools.instanceColor.array;
    for (let i = 0; i < count; i++) {
      let lift = 0, energy = 0, r = 0, g = 0, b = 0;
      const x = i % size, z = Math.floor(i / size);
      for (const wave of waves) {
        const age = (now - wave.start) * .001;
        if (age >= 1.85 || age < 0) continue;
        const dx = x - wave.x, dz = z - wave.z;
        const distance = Math.sqrt(dx*dx + dz*dz), lag = distance - age * 5.5;
        const gain = wave.strength * Math.min(1, (1.85 - age) * 2.5) / (1 + .15 * distance);
        const peak = Math.exp(-1.65 * lag * lag);
        const trail = Math.exp(-1.35 * (lag + 1.24) ** 2);
        const core = distance === 0 ? Math.exp(-age * 3) : 0;
        lift += gain * (.91 * peak - .32 * trail + .52 * core);
        const light = gain * (peak + .38 * trail + .94 * core);
        energy += light;
        r += light * wave.tint[0];
        g += light * wave.tint[1];
        b += light * wave.tint[2];
      }
      const j = i * 16 + 13, k = i * 3;
      body[j] = feet[j] = Math.max(.055, body[j] + Math.min(.91, lift));
      const amount = Math.min(1,energy*.92), scale = amount / Math.max(.001,energy);
      r *= scale; g *= scale; b *= scale;
      const base = globes.material.color, neutral = 1 - .95 * amount;
      tint[k] = neutral + 1.12 * r / Math.max(.08,base.r);
      tint[k+1] = neutral + 1.12 * g / Math.max(.08,base.g);
      tint[k+2] = neutral + 1.12 * b / Math.max(.08,base.b);
      floor[k] = 1 + 1.22 * r / Math.max(.12,base.r);
      floor[k+1] = 1 + 1.22 * g / Math.max(.12,base.g);
      floor[k+2] = 1 + 1.22 * b / Math.max(.12,base.b);
    }
    upload(globes.instanceMatrix); upload(cups.instanceMatrix);
    upload(globes.instanceColor); upload(pools.instanceColor);
  }
  return {apply};
}
