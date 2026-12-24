import {DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping} from '../../src/engine/index.js';

// A single tile for the entire sculpture. R/G encode the slopes of cleft
// stone, B its mineral grain, A the finer tooth of the inserts and metal.
// Wrap at every octave so there is no seam when the table turns.
function surfaceMap() {
  const size = 128, mask = size - 1;
  let seed = 2719;
  const random = () => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return seed / 4294967296 - .5;
  };
  const index = (x,y) => (x & mask) + size * (y & mask);
  const height = new Float32Array(size*size);
  for (let step = 16; step >= 1; step >>= 1) {
    const strength = .28 * Math.pow(step, .28);
    const lattice = new Float32Array(height.length);
    for (let y=0; y<size; y+=step) for (let x=0; x<size; x+=step) lattice[index(x,y)] = random();
    for (let y=0; y<size; y++) {
      const j = y - y%step, v = (y-j)/step;
      for (let x=0; x<size; x++) {
        const i = x - x%step, u = (x-i)/step;
        const a = lattice[index(i,j)]*(1-u) + lattice[index(i+step,j)]*u;
        const b = lattice[index(i,j+step)]*(1-u) + lattice[index(i+step,j+step)]*u;
        height[index(x,y)] += (a*(1-v) + b*v)*strength;
      }
    }
  }
  const texels = new Uint8ClampedArray(4*size*size);
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const i = index(x,y);
    texels[4*i] = 128 + 268*(height[index(x-1,y)]-height[index(x+1,y)]);
    texels[4*i+1] = 128 + 268*(height[index(x,y-1)]-height[index(x,y+1)]);
    texels[4*i+2] = 128 + 221*height[i];
    texels[4*i+3] = 128 + 255*random();
  }
  const map = new DataTexture(new Uint8Array(texels.buffer),size,size);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

export function finishField(opal, copper, slate, reflection) {
  const grain = surfaceMap();
  // Keep the standard lighting pipeline. Change surface properties before
  // lighting, then add local bounce light in linear space before tone mapping.
  function surface(material, key, {vertex = '', sample = '', relief = '', light = ''}) {
    material.onBeforeCompile = shader => {
      shader.uniforms.grainMap = {value: grain};
      // The copper reads the same per-instance tint as the glass. Keep its
      // base reflectance independent of the colour of that light.
      if (material === copper) {
        shader.uniforms.lampTint = {value: opal.color};
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', '');
      }
      shader.vertexShader = 'out vec4 part; out vec2 sight;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        part = vec4(position, 0.);
        #ifdef USE_INSTANCING
          part.w = dot(instanceMatrix[3].xz, vec2(13.47, 9.26));
        #endif
        ${vertex}
      `);
      shader.fragmentShader = 'in vec4 part; in vec2 sight; uniform sampler2D grainMap; uniform vec3 lampTint;\n' +
        shader.fragmentShader
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + sample)
          .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + relief)
          .replace('#include <opaque_fragment>', light + '\n#include <opaque_fragment>');
    };
    material.customProgramCacheKey = () => key;
  }
  // Slight changes in the density of the milk glass. Let the actual key
  // and rim lights make the small, moving highlights on the polished skin.
  surface(opal, 'phase-opal', {light: `
    vec3 p = part.xyz;
    float veil = sin(dot(p,vec3(14.,8.,-6.)) + part.w + 1.3*sin(p.y*15. + p.z*9.));
    float milk = sin(dot(p,vec3(7.,-13.,16.)) - part.w + veil);
    float seat = smoothstep(-.06,.112,p.y);
    vec2 cloud = texture(grainMap,p.xy*.78 + p.z*.28 + part.w*.27).ba-.5;
    float density = 1. + .027*milk + .017*veil + .12*cloud.x + .026*cloud.y;
    float rim = pow(1.-clamp(normal.z,0.,1.),2.);
    float haze = smoothstep(-.17,.2,nWorld.y);
    float glow = pow(max(0.,dot(normal,vec3(-.18,.26,.948))),4.);
    // The instance tint also colours the light within the glass.
    outgoingLight = totalSpecular + (totalDiffuse + totalEmissiveRadiance*vColor)
      * density * mix(.57,1.,seat) * (.85+.11*haze+.18*glow)
      + vec3(.105,.065,.04)*(1.-seat)+diffuseColor.rgb*.145*rim;
  `});
  // Turning marks follow the profile of the spun cup and its rolled edge.
  // Fade the grooves below one pixel instead of allowing them to shimmer.
  surface(copper, 'phase-copper', {sample: `
    vec3 p = part.xyz;
    float arc = (length(p.xz) - p.y) * 276.;
    vec2 lathe = texture(grainMap,vec2(p.x*.32+p.z*.19,arc*.005)+part.w*.17).ba-.5;
    float cut = .6*lathe.y + .38*sin(arc + .65*sin(arc*.39) + part.w) * (1.-smoothstep(.9,3.1,fwidth(arc)));
    float patina = sin(dot(p,vec3(24.,8.,14.)) + part.w) * sin(p.z*30. - p.x*15. + part.w);
    float wear = .5 + .5*sin(dot(p,vec3(-9.,10.,6.)) + part.w);
    float spin = sin(arc*.26+part.w+.4*patina)*(1.-smoothstep(1.,3.,fwidth(arc)*.26));
    float footprint = min(1.,length(fwidth(afNormal)));
    roughnessFactor = clamp(roughnessFactor*.64 + .065 + .052*patina + .085*cut+.092*footprint,.205,.5);
    diffuseColor.rgb *= (1.+.092*patina+.11*cut+.06*spin)*mix(vec3(.9,.81,.76),vec3(1.03,1.,.96),wear);
  `, light: `
    // The brushed copper picks up the cool sky, other lights at the
    // horizon and the dark slate underneath. Blur across curved edges.
    float blur = .085+.28*material.rough+.38*min(1.,fwidth(rWorld.y));
    float horizon = 1.-smoothstep(.01,blur+.14,abs(rWorld.y+.12));
    float sky = smoothstep(.09,.66,rWorld.y);
    float width = (rWorld.x+.48)/(.07+blur);
    float copperGlint = exp(-width*width)*smoothstep(-1.,.19,rWorld.y);
    float buff = 1.+.26*cut+.077*spin+.11*patina+.27*lathe.x;
    float recess = mix(.47,1.,smoothstep(.0,.115,afWorld.y));
    float grazing = 1.-smoothstep(.02,.22+blur,abs(rWorld.x-.67));
    float edgeLight = grazing*smoothstep(-1.,-.26,rWorld.y);
    vec3 room = (.087+.47*sky+1.14*copperGlint+.32*edgeLight)*vec3(1.,.86,.72) +
      horizon*(.34+.64*lampTint*vColor);
    outgoingLight = (.82*totalDiffuse+.85*totalSpecular+
      room*diffuseColor.rgb*buff*(1.-roughnessFactor)*.62)*recess;
  `});
  // The pool shares its lamp's transform buffer. Remove the lift in the
  // vertex stage. For this orthographic scene all rays have the same
  // direction in table space, so the rim can occlude the inset without
  // cutting 49 holes in the top or drawing a second layer of geometry.
  surface(reflection, 'phase-well', {vertex: `
    part.y = part.w*.23;
    part.w = instanceMatrix[3].y;
    transformed.y += .006 - part.w;
    vec3 eye = vec3(0.,0.,1.) * mat3(viewMatrix) * mat3(modelMatrix);
    sight = eye.xz / max(.05,eye.y);
  `, light: `
    const float bore = .333, depth = .146;
    vec2 mouth = part.xz;
    float radius = length(mouth);
    float height = max(.0,part.w-.29);
    float falloff = 1./(1.+height*height*1.6);
    // Intersect the viewing ray with the wall or the bottom, whichever
    // comes first. Work in object space so the texture stays put.
    float a = max(.0001,dot(sight,sight)), b = dot(mouth,sight);
    float exitDepth = (b+sqrt(max(0.,b*b+a*(bore*bore-dot(mouth,mouth)))))/a;
    float hitDepth = clamp(exitDepth,0.,depth);
    vec2 hit = mouth-sight*hitDepth;
    vec2 foot = mouth-sight*depth;
    float r = length(foot);
    float aa = clamp(.63*fwidth(r),.002,.065);
    float wall = smoothstep(bore-aa,bore+aa,r);
    vec2 inward = -hit/bore;
    vec4 grain = texture(grainMap,hit*1.1+part.y+hitDepth*vec2(.28,.88))-.5;
    float nap = .48*grain.a+.26*grain.b+.19*grain.r;
    float ledge = 1.-smoothstep(.0,.026+aa,abs(hitDepth-.052));
    vec2 viewDir = sight*inversesqrt(a);
    vec2 glint = mat2(.91,.41,-.41,.91)*viewDir;
    float polish = max(0.,dot(inward,glint));
    float reflected = smoothstep(.91,1.,polish)*(.6+.4*grain.g);
    float groove = (1.-smoothstep(.0,.013+aa,abs(hitDepth-.093)));
    vec3 bounced = diffuseColor.rgb*(.12+.75*opacity);
    vec3 sleeve = vec3(.45,.159,.066)*(.115+.33*pow(polish,4.)+.31*ledge+.88*reflected) +
      bounced*(.11+.33*falloff)*max(0.,dot(inward,sight));
    sleeve *= (.92+.22*grain.a-.58*groove)*(1.-.79*hitDepth/depth);
    float contact = 1.-smoothstep(.07,.325,r);
    float lip = 1.-smoothstep(.0,.016+aa,abs(r-.255));
    float inner = 1.-smoothstep(.02,.26,length(foot+vec2(.04,-.02)));
    float footLight = .25+.66*falloff;
    vec3 pad = vec3(.012,.017,.024) + bounced*footLight*(.43+inner);
    pad *= (.39+.74*contact)*(1.+nap);
    pad += vec3(.14,.061,.031)*lip*(.61+.52*grain.a);
    float inside = 1.-smoothstep(.326,.34,radius);
    float spill = (1.-smoothstep(.34,.48,radius))*(.06+.18*falloff);
    outgoingLight = mix(bounced*.7,mix(pad,sleeve,wall),inside);
    diffuseColor.a = mix(spill,1.,inside);
  `});
  surface(slate, 'phase-slate', {
    vertex: `
      part.xz += position.y * vec2(.72,.48);
      sight = modelMatrix[0].xz;
    `,
    sample: `
      vec2 plane = part.xz;
      vec2 st = mat2(.43,-.18,.11,.77)*plane;
      vec4 rock = texture(grainMap,st) - .5;
      vec4 fleck = texture(grainMap,mat2(.6,-.36,.33,.61)*plane * 2.07) - .5;
      float mineral = rock.b*.38 + fleck.b*.21 + fleck.a*.175;
      diffuseColor.rgb *= 1.+mineral;
      roughnessFactor = clamp(.54+.19*rock.b+.14*fleck.a,.35,.78);
    `,
    relief: `
      vec2 slope = .089*rock.rg+.108*fleck.rg;
      float c = sight.x, s = -sight.y;
      vec2 tilt = mat2(c,-s,s,c)*slope;
      normal = normalize(normal + mat3(viewMatrix)*vec3(tilt.x,0.,tilt.y));
    `,
    light: `
      vec2 local = plane - clamp(floor(plane+.5),vec2(-3.),vec2(3.));
      float contact = 1.-smoothstep(.342,.434,length(local));
      #if NUM_DIR_LIGHTS > 0
        vec3 sun = directionalLights[0].direction * mat3(viewMatrix);
        vec2 dir = mat2(c,s,-s,c)*sun.xz;
        float shade = 1.-smoothstep(.335,.422,length(local+.067*dir));
        contact = max(contact,shade*.69);
      #endif
      outgoingLight *= (1.+.73*mineral)*(1.-.74*contact*smoothstep(.8,1.,nWorld.y));
    `
  });
  return grain;
}
