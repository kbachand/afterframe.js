import * as AF from '../../src/engine/index.js';
import {metal} from './studio.mjs';

// Bake a small, tileable piece of pressed leather once. RG holds the two
// surface slopes, B the height of the grain and A independent metal grain.
// All three finishes share this linear texture and its filtered mip levels.
export function surfaceMap() {
  const size=256, cells=32, mask=size-1;
  let seed=1935;
  function random() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/4294967296;
  }
  const offset=Float32Array.from({length:cells*cells*2},random);
  const heights=new Float32Array(size*size);
  const pixels=new Uint8ClampedArray(4*size*size);
  const index=(x,y)=>(x&mask)+size*(y&mask);
  const angle=2*Math.PI/size;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    // Bend the creases at two scales, keeping the boundary periodic.
    const u=x*cells/size+.48*Math.sin(angle*(y*3+x))+.15*Math.sin(angle*(x*7-y*12));
    const v=y*cells/size+.38*Math.cos(angle*(x*4-y))+.13*Math.cos(angle*(x*13+y*5));
    const ix=Math.floor(u),iy=Math.floor(v);
    let first=8,second=8;
    for(let j=iy-1;j<=iy+1;j++)for(let i=ix-1;i<=ix+1;i++){
      const k=2*((i&(cells-1))+cells*(j&(cells-1)));
      const dx=u-i-offset[k],dy=v-j-offset[k+1],d=dx*dx+dy*dy;
      if(d<first){second=first;first=d;}
      else if(d<second)second=d;
    }
    const gap=Math.sqrt(second)-Math.sqrt(first);
    const rise=1-Math.exp(-4.5*gap);
    heights[index(x,y)]=.82*rise+.14*random()+.04*Math.sin(angle*(x*5+y*7));
  }
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const k=4*index(x,y);
    pixels[k]=128+148*(heights[index(x-1,y)]-heights[index(x+1,y)]);
    pixels[k+1]=128+148*(heights[index(x,y-1)]-heights[index(x,y+1)]);
    pixels[k+2]=255*heights[index(x,y)];
    pixels[k+3]=255*random();
  }
  const map=new AF.DataTexture(new Uint8Array(pixels.buffer),size,size);
  map.wrapS=map.wrapT=AF.RepeatWrapping;
  map.minFilter=AF.LinearMipmapLinearFilter;
  map.magFilter=AF.LinearFilter;
  map.generateMipmaps=true;
  map.anisotropy=4;
  map.needsUpdate=true;
  return map;
}

// Work in the physical shader before direct light and reflections. The
// frame stays fixed in the studio and the viewer orbits the instrument.
function surface(map,color,metalness,roughness,sample,relief,finish) {
  const material=metal(color,metalness,roughness,finish);
  material.map=map;
  const studio=material.onBeforeCompile;
  material.onBeforeCompile=shader=>{
    studio(shader);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <map_fragment>',sample)
      .replace('#include <normal_fragment_maps>',relief);
  };
  return material;
}

export function covering(map,color) {
  return surface(map,color,.035,.52,`
    // A low frequency warp breaks up repeated creases on long flat panels.
    vec2 warp=texture(map,vUv*.061).rg-.5;
    vec4 hide=texture(map,vUv*vec2(.88,1.08)+warp*.022);
    vec4 pores=texture(map,vec2(-vUv.y,vUv.x)*1.74);
    float grainHeight=.68*hide.b+.32*pores.b;
    diffuseColor.rgb *= .43+.57*grainHeight+.09*warp.y;`,`
    vec3 axis=normal*mat3(viewMatrix);
    vec3 along=length(axis.xz)>.001?normalize(vec3(axis.z,0.,-axis.x)):vec3(1.,0.,0.);
    vec3 across=cross(axis,along);
    vec2 slope=(hide.rg-.5)*vec2(.63,.81)+(pores.gr-vec2(.5))*vec2(.21,-.21);
    normal=normalize(normal+mat3(viewMatrix)*(along*slope.x+across*slope.y));
    roughnessFactor+=.18*(.55-grainHeight);`,`
    float rim=smoothstep(.18,.29,afWorld.y)*smoothstep(0.,.095,2.38-afWorld.y);
    float mount=smoothstep(1.235,1.53,length(afWorld.xy-vec2(.35,1.51)));
    float socket=smoothstep(.18,.32,length(afWorld.xy-vec2(-1.58,1.91)));
    float release=smoothstep(.18,.30,length(afWorld.xy-vec2(1.98,1.94)));
    float contact=(.16+.84*mount)*(.32+.68*socket*release);
    float shade=smoothstep(1.1,1.73,length(afWorld.xy-vec2(.54,1.33)));
    outgoingLight*=(.39+.61*rim)*mix(1.,contact*(.65+.35*shade),smoothstep(.45,.82,afWorld.z));
    // Light falls off under the lip, the strap mounts and the film door.
    float lug=length(vec2(afWorld.z,afWorld.y-2.22));
    float hinge=abs(afWorld.z+.52);
    float shadeLug=mix(1.,.26+.74*smoothstep(.12,.28,lug),smoothstep(2.55,2.73,abs(afWorld.x)));
    shadeLug*=mix(1.,.19+.81*smoothstep(.02,.13,hinge),smoothstep(2.55,2.73,-afWorld.x));
    float door=length(max(abs(afWorld.xy-vec2(0.,1.34))-vec2(.62,.55),0.));
    float shadeDoor=mix(1.,1.-.76*exp(-door*15.),smoothstep(.72,.91,-afWorld.z));
    outgoingLight*=shadeLug*shadeDoor*(.72+.33*smoothstep(-.1,2.3,afWorld.y));
    outgoingLight*=.70+.30*smoothstep(0.,.22,2.36-afWorld.y);`);
}

export function brushedAlloy(map) {
  return surface(map,0xc9c8c1,.82,.365,`
    // Keep the cutting direction constant across the curved shoulders.
    vec2 metalUV=vec2(afWorld.x+.74*afWorld.z,afWorld.y);
    // Follow the top surface with a second projection. Blending the
    // samples avoids dragging a streak across the rolled shoulder.
    float shoulder=smoothstep(.15,.95,abs((normalize(afNormal)*mat3(viewMatrix)).y));
    float tool=texture(map,metalUV*vec2(.054,1.19)).a-.5;
    float satin=texture(map,metalUV*vec2(.87,1.46)).a-.5;
    float topGrain=texture(map,afWorld.xz*vec2(.054,1.19)).a-.5;
    float cut=mix(.78*tool+.40*satin,.84*topGrain,shoulder);
    diffuseColor.rgb*=1.+cut*.42;`,`
    roughnessFactor+=cut*.095;`,`
    // Wide strip lights and dark flags reflected by the satin aluminium.
    float band=dot(rWorld,vec3(.94,.13,.23));
    float flag=smoothstep(-.56,-.18,band)*(1.-smoothstep(.16,.74,band));
    float front=smoothstep(.64,.92,nWorld.z);
    vec2 window1=max(abs(afWorld.xy-vec2(1.96,2.73))-vec2(.36,.19),0.);
    vec2 window2=max(abs(afWorld.xy-vec2(-.66,2.73))-vec2(.265,.13),0.);
    float frame=min(length(window1)-.065,length(window2)-.035);
    float lens=length(afWorld.xy-vec2(.35,1.51))-1.29;
    float pocket=min(frame,lens);
    float mount=1.-.6*exp(-max(0.,pocket)*26.);
    vec2 dial=vec2(afWorld.x+(afWorld.x<0.?2.02:-1.99),afWorld.z);
    float knob=length(dial)-.465;
    float button=length(afWorld.xz-vec2(-1.16,.174))-.25;
    vec2 shoe=max(abs(afWorld.xz-vec2(0.,-.17))-vec2(.41,.305),0.);
    float edgeDist=max(0.,min(min(knob,button),length(shoe)-.015));
    float contact=1.-.86*exp(-edgeDist*16.);
    float castShadow=1.-.28*(1.-smoothstep(.37,.68,length(dial-vec2(.115,-.07))));
    float top=smoothstep(.42,.96,nWorld.y);
    outgoingLight*=mix(1.,mount*(.69+.31*smoothstep(2.35,2.46,afWorld.y)),front);
    outgoingLight+=vec3(.115,.13,.15)*top;
    outgoingLight*=mix(1.,contact*castShadow*.59,top);
    outgoingLight*=(1.-.46*flag)*(1.+cut*.31);
    outgoingLight+=vec3(.21,.23,.26)*exp(-12.*(band-.48)*(band-.48))*(1.-top)*mount;
  `);
}

// A recessed reticle, interior baffles and reflected strip lights at
// different depths. This material only belongs to the small finder windows.
export function finderGlass() {
  return metal(0x0b1920,.35,.22,`
    bool rear=afWorld.z<0.;
    bool small=afWorld.x<0.;
    vec2 center=small?vec2(-.66,2.73):rear?vec2(1.91,2.71):vec2(1.96,2.73);
    vec2 extent=small?vec2(.26,.125):rear?vec2(.305,.14):vec2(.325,.164);
    vec2 p=(afWorld.xy-center)/extent;
    vec2 eye=normalize(cameraPosition-afWorld).xy;
    vec2 q=p+eye*.4;
    vec2 frame=abs(q)*vec2(.84,.97);
    float gate=max(frame.x,frame.y);
    float field=1.-smoothstep(.49,.78,gate);
    float glint=exp(-75.*abs(gate-.59));
    vec2 inner=q*vec2(1.,.63);
    float ring=length(inner);
    float stripe=p.x-.19*p.y+.9*eye.x;
    if(small)stripe+=.62;
    float strip=smoothstep(-.23,.11,stripe)*(1.-smoothstep(.25,.30,stripe));
    float top=1.-smoothstep(.0,.12,abs(p.y-.28*p.x+eye.y-.95));
    vec3 glass=vec3(.003,.009,.014)+field*vec3(.005,.034,.044);
    glass+=vec3(.008,.023,.028)*exp(-26.*abs(ring-.39));
    glass+=vec3(.09,.115,.12)*glint;
    if(small)glass=glass*.34+vec3(.002,.011,.015)*field;
    glass+=mix(vec3(.04,.026,.062),vec3(.032,.093,.11),strip)*(.5+.5*p.y);
    glass+=vec3(.14,.17,.18)*top*smoothstep(-1.,.9,p.x);
    if(small)glass+=vec3(.12,.14,.13)*exp(-16.*abs(stripe-.19));
    glass*=1.-.68*smoothstep(.78,1.,max(abs(p.x),abs(p.y)));
    outgoingLight=mix(outgoingLight,glass,smoothstep(.8,.995,abs(nWorld.z)));
  `);
}
