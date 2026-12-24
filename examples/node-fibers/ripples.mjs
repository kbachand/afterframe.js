import {Color, Vector3} from '../../src/engine/index.js';

// A polished shell over coloured opal. Shade the interface in view space,
// then return it to the normal tone mapper and colour pipeline. The lamps
// are small, so filter the reflected studio strips at their pixel footprint.
function finish(material, body, part) {
  material.onBeforeCompile = shader => {
    if (part === 'slate') {
      shader.vertexShader = 'out vec2 platePosition; out vec2 plateAxis;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', `
          #include <begin_vertex>
          platePosition = position.xz;
          plateAxis = modelMatrix[0].xz;
        `);
      shader.fragmentShader = 'in vec2 platePosition; in vec2 plateAxis;\n' + shader.fragmentShader;
    }
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', body + '\n#include <opaque_fragment>');
  };
  material.customProgramCacheKey = () => body;
}

export function finishField(opal, brass, slate, reflection) {
  finish(opal, `
    vec3 lens = normalize(afNormal);
    vec3 ray = reflect(vec3(0.,0.,-1.),lens);
    float edge = 1. - clamp(lens.z,0.,1.);
    float fresnel = .045 + .955 * pow(edge, 4.6);
    float pixel = clamp(fwidth(lens.x) + fwidth(lens.y),.016,.36);
    // A warm floor below the equator, a dark flag, and a pair of softboxes.
    float floorLight = smoothstep(.12,.93,-ray.y);
    vec3 studio = mix(vec3(.018,.028,.055),vec3(.65,.76,.92),smoothstep(.04,1.,ray.y));
    studio += vec3(.66,.36,.135)*floorLight;
    vec2 q = mat2(.956,.294,-.294,.956)*lens.xy;
    q += vec2(.021*afWorld.x, .013*afWorld.z-.014*afWorld.y);
    float softbox = (1.-smoothstep(.17,.19+.45*pixel,abs(q.x+.23))) *
                    (1.-smoothstep(.057,.057+.38*pixel,abs(q.y-.49+.32*q.x*q.x)));
    float strip = (1.-smoothstep(.022,.03+.33*pixel,abs(q.x-.62+.35*q.y*q.y))) *
                  (1.-smoothstep(.21,.21+.33*pixel,abs(q.y-.05)));
    vec3 glass = diffuseColor.rgb;
    float belly = exp(-5.8*dot(lens.xy-vec2(.16,-.34),lens.xy-vec2(.16,-.34)));
    float horizon = smoothstep(-.22,.21,lens.y);
    vec3 inner = glass*(.026+.19*horizon+.57*belly+.17*edge);
    // The glass picks up a dark arc from the base and focuses transmitted
    // light in a thin crescent just above the metal lip.
    float band = smoothstep(.32,.54,-lens.y)*(1.-smoothstep(.55,.68,-lens.y));
    float caustic = 1.-smoothstep(.01,.10+pixel*.25,abs(length(lens.xy-vec2(.07,.04))-.74));
    inner += (glass*.44 + vec3(.084,.055,.033))*caustic*band;
    inner *= 1.-.54*band*(1.-caustic);
    inner *= .54 + .46*smoothstep(-.96,-.38,lens.y);
    vec3 light = .17*totalDiffuse + .16*totalEmissiveRadiance + inner;
    float contour = smoothstep(.26,.74,edge)*(1.-smoothstep(.72,.98,edge));
    outgoingLight = mix(light,studio,fresnel)+.47*totalSpecular+
      contour*(glass*.29+vec3(.095,.115,.125))+
      vec3(1.,.954,.87)*softbox*.56+vec3(.61,.8,1.)*strip*.35;
  `);
  finish(brass, `
    vec3 reflected = reflect(vec3(0.,0.,-1.),normal);
    float key = smoothstep(.69,.96,reflected.y);
    float band = 1.-smoothstep(.04,.18,abs(reflected.x+.56));
    float flag = smoothstep(-.4,.08,reflected.y);
    float occlusion = mix(.34,1.,smoothstep(.015,.22,afWorld.y));
    vec3 alloy = vec3(.93,.62,.31);
    outgoingLight = outgoingLight*(.18+.21*flag)+
      alloy*(.019+key*.65+band*.38)+vec3(.14,.12,.105)*pow(1.-facing,3.);
    outgoingLight *= occlusion;
  `);
  finish(reflection, `
    // A recessed graphite socket, a champagne bevel and a reflected pool
    // that picks up the same impulse as the glass above it.
    float d = length(vUv-.5)*2.;
    float aa = min(.14, fwidth(d)*.66);
    float cavity = 1.-smoothstep(.715-aa,.715+aa,d);
    float trim = 1.-smoothstep(.009,.034+aa,abs(d-.625));
    vec3 reflected = diffuseColor.rgb*(.11+.9*opacity);
    outgoingLight = mix(vec3(.023,.034,.049)+reflected*.6,
      vec3(.003,.005,.009)+reflected*(.028+.22*d*d),cavity)+trim*vec3(.082,.065,.046);
    diffuseColor.a = 1.-smoothstep(.74,1.,d);
  `);
  finish(slate, `
    vec2 plane = platePosition;
    float grain = fract(52.982*fract(dot(floor(plane*160.),vec2(.06711,.005837))));
    float edge = pow(1.-facing,3.);
    outgoingLight *= .61+.085*grain;
    outgoingLight += vec3(.065,.083,.105)*edge;
    #if NUM_DIR_LIGHTS > 0
      // Local contact shadow for each socket. Transform the sun into the
      // moving plate so a turn or a daylight adjustment moves the shadow.
      vec3 sun = directionalLights[0].direction * mat3(viewMatrix);
      vec2 direction = mat2(plateAxis.x,-plateAxis.y,plateAxis.y,plateAxis.x)*sun.xz;
      direction *= inversesqrt(max(.00001,dot(direction,direction)));
      vec2 local = plane - clamp(floor(plane+.5),vec2(-3.),vec2(3.));
      float behind = -dot(local,direction);
      float side = abs(dot(local,vec2(-direction.y,direction.x)));
      float reach = clamp(.69-sun.y*.34,.32,.66);
      float penumbra = .036+.17*max(0.,behind);
      float shadow = (1.-smoothstep(.02,penumbra+.045,side))*smoothstep(0.,.16,behind)*
        (1.-smoothstep(.25,reach,behind));
      float seat = 1.-smoothstep(.22,.45,length(local));
      outgoingLight *= 1.-smoothstep(.85,1.,nWorld.y)*max(.59*shadow,.52*seat);
    #endif
  `, 'slate');
}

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
