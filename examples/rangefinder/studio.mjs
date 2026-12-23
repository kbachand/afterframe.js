import * as AF from '../../src/engine/index.js';

// Build the illuminated surfaces in linear space. The slots below extend the
// physical shader, so the room highlights follow the eye as the camera orbits.
export function metal(color, metalness = .82, roughness = .32, finish = '') {
  const material = new AF.MeshPhysicalMaterial({color, metalness, roughness});
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 r = rWorld;
      float blur = material.rough * .25;
      float leftBox = smoothstep(.28, .85, r.z) *
        (1. - smoothstep(.12, .12+blur, abs(r.x+.58))) *
        (1. - smoothstep(.52, .52+blur, abs(r.y-.09)));
      float rightBox = smoothstep(.22, .6, r.z) *
        (1. - smoothstep(.08, .08+blur, abs(r.x-.81)));
      float overhead = smoothstep(.58, .75, r.y) *
        (1. - smoothstep(.21, .21+blur, abs(r.z-.21)));
      outgoingLight += afF * (vec3(1.45,1.36,1.22)*leftBox +
        vec3(1.,1.2,1.55)*rightBox + vec3(1.1,1.09,1.01)*overhead) * (1.-material.rough);
      ` + finish + `
      #include <opaque_fragment>`);
  };
  return material;
}

// A little relief on the painted shell and directional grain in the alloy.
export const grain = `
  vec2 p = vec2(afWorld.x + afWorld.z*.73, afWorld.y + afWorld.z*.29);
  float grain = fract(52.982*fract(dot(floor(p*vec2(104.,349.)),vec2(.06711,.005837))));
  outgoingLight *= .95+.10*grain;`;

export const enamel = `
  vec2 p = vec2(afWorld.x + afWorld.z*.77, afWorld.y + afWorld.z*.4);
  float grit = fract(52.982*fract(dot(floor(p*121.),vec2(.06711,.005837))));
  float rim = smoothstep(.12, .27, afWorld.y)*smoothstep(0.,.11,2.38-afWorld.y);
  float mount = smoothstep(1.13,1.49,length(afWorld.xy-vec2(.35,1.51)));
  float socket = smoothstep(.18,.36,length(afWorld.xy-vec2(-1.54,1.94)));
  float release = smoothstep(.17,.42,length(afWorld.xy-vec2(2.02,1.90)));
  float front = smoothstep(.4,.85,afWorld.z);
  outgoingLight *= (.87+.26*grit)*(.56+.44*rim)*
    mix(1.,(.29+.71*mount)*(.58+.42*socket*release),front);`;

// A fixed instrument on a seamless sweep. Approximate the soft contact
// footprint analytically, including the overhang under the lens barrel.
export function sweep() {
  const material = new AF.MeshBasicMaterial({toneMapped:false});
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec2 p = afWorld.xz;
      vec2 d = max(abs(p)-vec2(2.48,.66),0.);
      float foot = exp(-11.*dot(d,d));
      vec2 lens = (p-vec2(.35,1.56))*vec2(1.1,1.35);
      vec2 s = (p-vec2(1.26,-.32))*vec2(.31,.61);
      vec2 u = p - vec2(.8,.25);
      float occlusion = (1.-.975*foot)*(1.-.82*exp(-dot(s,s)))*
        (1.-.72*exp(-dot(lens,lens)*1.5))*(1.-.37*exp(-.15*dot(u,u)));
      float light = .5+.5*tanh(-p.x*.19+p.y*.19+.44);
      vec3 paper = mix(vec3(.17,.235,.30),vec3(.84,.84,.78),light);
      float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))));
      // A tall viewport can see over the sweep. Fade into the clear color.
      outgoingLight = mix(paper * (occlusion + (grain-.5)*.014),
        vec3(.17,.235,.30),smoothstep(30.,65.,length(p)));
      #include <opaque_fragment>`);
  };
  const floor = new AF.Mesh(new AF.PlaneGeometry(180,180), material);
  floor.rotation.x = -Math.PI/2;
  return floor;
}

// The iris and coating are analytic. A curved field bends the reflections
// of two strip lights across the glass. F-stop changes the pupil diameter.
export function optics(stop) {
  const material = new AF.MeshBasicMaterial({toneMapped:false});
  material.onBeforeCompile = shader => {
    shader.uniforms.stopNumber = stop;
    shader.fragmentShader = 'uniform float stopNumber;\n' +
      shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec2 p = vUv*2.-1.;
        float r=length(p), a=atan(p.y,p.x);
        vec2 eye = normalize(cameraPosition-afWorld).xy;
        float angle = (a+.36*log(stopNumber))*1.27323954;
        float blade = fract(angle+.5)-.5;
        float edge = r*cos(blade*.78539816);
        float opening = .88/stopNumber;
        float iris = smoothstep(opening-.009,opening+.009,edge);
        vec3 tint = vec3(.008,.012,.017)+vec3(.005,.008,.019)*(.5+blade);
        tint *= .46+.54*smoothstep(.0,.022,abs(blade+.5));
        tint *= 1. - .72*smoothstep(.45,.70,r);
        vec3 glass = mix(vec3(.001,.002,.004),tint,iris);
        vec2 q=p*(.88+.31*r*r)+eye*.66;
        float ring=length(q);
        glass += vec3(.011,.005,.033)*exp(-62.*pow(abs(r-.76),2.));
        glass += vec3(.048,.012,.018)*exp(-135.*pow(abs(ring-.69),2.));
        glass += vec3(.006,.058,.066)*exp(-82.*pow(abs(length(p-eye*.44)-.71),2.));
        glass += vec3(.016,.021,.025)*(.5+.5*cos(230.*r))*smoothstep(.58,.84,r);
        glass += vec3(.022,.032,.056)*exp(-89.*abs(r-.57));
        glass += vec3(.014,.095,.087)*exp(-70.*abs(length(p+.19*eye)-.50));
        glass += vec3(.16,.27,.25)*exp(-115.*abs(r-.94));
        glass += vec3(.16,.068,.23)*exp(-125.*abs(r-.86));
        vec2 stripe=mat2(.88,-.475,.475,.88)*q;
        vec2 box=abs(stripe-vec2(-.44,.61));
        float sky=(1.-smoothstep(.22,.26,box.x))*(1.-smoothstep(.063,.088,box.y));
        glass += vec3(.27,.41,.51)*sky*(.3+.7*smoothstep(-.62,-.1,stripe.x));
        glass += vec3(.42,.23,.085)*exp(-17.*abs(stripe.y+.64))*
          (1.-smoothstep(.16,.39,abs(stripe.x-.12)));
        glass += vec3(.24,.46,.55)*exp(-80.*abs(ring-.63))*smoothstep(.24,.67,q.y);
        glass += vec3(.8,.98,1.)*exp(-900.*dot(q-vec2(-.24,.27),q-vec2(-.24,.27)));
        outgoingLight=glass*(1.-smoothstep(.94,1.,r));
        #include <opaque_fragment>`);
  };
  return material;
}
