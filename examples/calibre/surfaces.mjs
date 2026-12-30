import * as A from '../../src/engine/index.js';

function facePrint(size) {
  const paper = document.createElement('canvas');
  paper.width = paper.height = size;
  const ctx = paper.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0,0,size,size);
  ctx.translate(size/2,size/2);
  ctx.scale(size/5,size/5);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  function text(str, y, height, family, tracking=0) {
    ctx.font = '100px '+family;
    ctx.save();
    ctx.translate(0,y);
    ctx.scale(height/100,height/100);
    if (!tracking) ctx.fillText(str,0,0);
    else {
      const widths = Array.from(str, c => ctx.measureText(c).width+tracking);
      let x = -widths.reduce((a,b)=>a+b)/2;
      for (let i=0;i<str.length;i++) {
        ctx.fillText(str[i],x+widths[i]/2,0);
        x += widths[i];
      }
    }
    ctx.restore();
  }
  for (let i=0;i<300;i++) {
    const major=i%25===0, second=i%5===0;
    const w=major?.028:second?.016:.006;
    ctx.fillRect(-w/2,-2.44,w,major?.138:second?.10:.046);
    if(major) text(String(i/5||60).padStart(2,'0'),-2.235,.087,'Arial');
    ctx.rotate(Math.PI/150);
  }
  text('AFTERFRAME',-1.04,.192,'Georgia',9);
  text('AUTOMATIC',-.802,.072,'Arial',38);
  text('Nº  0 1',-1.50,.093,'Georgia');
  for (const sign of [-1,1]) {
    ctx.fillRect(sign*.36-.13,-1.502,.26,.008);
  }
  const tex=new A.Texture(paper);
  tex.anisotropy=8;
  tex.needsUpdate=true;
  return tex;
}

function grain() {
  const size=256, bytes=new Uint8Array(size*size*4);
  let n=802;
  for(let i=0;i<bytes.length;i++) {
    n=(Math.imul(n,1664525)+1013904223)>>>0;
    bytes[i]=n>>>24;
  }
  const t=new A.DataTexture(bytes,size,size);
  t.wrapS=t.wrapT=A.RepeatWrapping;
  t.magFilter=A.LinearFilter;
  t.minFilter=A.LinearMipmapLinearFilter;
  t.generateMipmaps=true;
  t.needsUpdate=true;
  return t;
}

const vertexShader=`
  varying vec3 p,n,local;
  void main(){
    local=position;
    p=(modelMatrix*vec4(position,1.)).xyz;
    n=normalMatrix*normal;
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }`;

// Finite light panels in a dark studio. Parallax moves the bright strip
// across even a flat polished facet as the camera moves.
const fragmentShader=`
  varying vec3 p,n,local;
  uniform vec3 base,dialColor,hands;
  uniform sampler2D noiseMap,ink;
  uniform float softness,lamp;
  uniform int finish;
  vec3 studio(vec3 r,float s){
    vec3 d=normalize(r+p*.22);
    float x=d.x+lamp*.48+.22*d.y;
    float y=d.y-lamp*.12;
    float key=1.-smoothstep(.14-s*.4,.14+s,abs(x+.49));
    float strip=1.-smoothstep(.036,.043+s,abs(x-.46));
    float fill=smoothstep(.1-s,.78+s,y);
    float rim=1.-smoothstep(.014,.054+s,abs(y+.64));
    return vec3(.006,.009,.014)
      +vec3(.14,.18,.26)*(.12+fill)*(.6+.4*d.z)
      +vec3(1.,.94,.82)*key*(2.6+1.7*y)
      +vec3(2.9,3.25,4.)*strip*(1.-y*.65)
      +vec3(1.,.72,.46)*(rim*1.1+smoothstep(.64,.87,x)*1.4)
      +vec3(.29,.32,.41)*smoothstep(-.75,-.66,x)*(1.-smoothstep(-.29,-.20,x));
  }
  float shadow(vec2 q,float angle,float len,float width){
    float t=dot(q,vec2(sin(angle),cos(angle)));
    return 1.-smoothstep(width,width+.048,length(q-clamp(t,-.31,len)*vec2(sin(angle),cos(angle))));
  }
  void main(){
    vec3 N=normalize(n*mat3(viewMatrix));
    vec3 V=normalize(cameraPosition-p);
    if(dot(N,V)<0.) N=-N;
    vec2 xy=p.xy;
    float a=atan(xy.y,xy.x);
    float r=length(xy);
    vec2 grainUV=local.xy+local.zz*.38;
    vec3 grit=texture(noiseMap,grainUV*1.55).rgb-.5;
    float score=texture(noiseMap,vec2(r*1.8,a*.019)).r-.5;
    vec3 L=normalize(vec3(-.54+lamp,.72,.82));
    vec3 color;
    if(finish==1){
      vec2 uv=xy*.2+.5;
      float printValue=texture(ink,uv).r;
      vec2 dir=xy/max(.001,r);
      float ray=texture(noiseMap,vec2(a*4.45634,r*.038)).g-.5;
      float radial=dot(dir,normalize(vec2(.52+lamp,.6)+V.xy*.85));
      float wave=sin(r*420.+2.*sin(46.*a+r*5.));
      float vis=1.-smoothstep(.4,3.,fwidth(r)*420.+abs(fwidth(a))*92.);
      float sun=.24+pow(abs(radial),5.)*1.9+pow(abs(radial),24.)*.5;
      sun*=1.+ray*.84+grit.b*.15+wave*.15*vis;
      float border=smoothstep(2.115,2.122,r);
      float occlusion=1.-.88*smoothstep(2.25,2.49,r);
      occlusion*=.4+.6*smoothstep(.931,1.065,length(xy+vec2(0.,1.02)));
      vec2 q=xy+.108*L.xy;
      occlusion*=1.-.65*shadow(q,hands.x,1.44,.067);
      occlusion*=1.-.54*shadow(q,hands.y,2.04,.043);
      occlusion*=1.-.29*shadow(q,hands.z,2.28,.009);
      float index=abs(fract(a*1.9098593+.5)-.5);
      occlusion*=1.-.73*(1.-smoothstep(.045,.119,index))*smoothstep(1.65,1.76,r)*(1.-smoothstep(2.10,2.19,r));
      color=dialColor*mix(.07+sun,.33+sun*.16,border);
      color+=vec3(.65,.48,.27)*(1.-smoothstep(.001,.009,abs(r-2.119)));
      color=mix(color,vec3(.95,.84,.62)*(.65+.25*radial),printValue)*occlusion;
    }else if(finish==2){
      vec2 uv=local.xy;
      float pores=texture(noiseMap,uv*.37).r;
      float band=texture(noiseMap,uv*vec2(.065,.32)).g;
      float shine=pow(max(0.,dot(N,normalize(L+V))),22.);
      color=base*(.15+pores+band*.4+grit.x*.19)+vec3(.085,.073,.065)*shine*(.29+pores);
    }else if(finish==3){
      vec3 R=reflect(-V,N);
      float f=.02+.65*pow(1.-abs(dot(N,V)),4.);
      vec3 coat=studio(R,.046);
      float amount=f*(.44+max(coat.r,coat.b)*.42);
      coat=min(coat,vec3(2.));
      gl_FragColor=vec4(coat,min(.48,amount));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }else{
      float s=softness;
      vec3 H=normalize(L+V);
      N=normalize(N+grit*s*.078);
      vec3 R=reflect(-V,N);
      float grazing=pow(1.-abs(dot(V,N)),5.);
      float brush=1.+s*(grit.b*.66+score*.92);
      vec3 metal=mix(base,vec3(1.),grazing);
      vec3 reflected=studio(R,s);
      float flag=smoothstep(.014,.05+s*.33,abs(R.x-.125*R.y+.136*xy.x+.296+lamp*.35));
      reflected*=.036+.964*flag;
      color=metal*(reflected*brush+.026+max(0.,dot(N,L))*.053);
      color+=metal*pow(max(0.,dot(N,H)),mix(510.,64.,s))*.85;
      if(finish==4){
        // Engine-turned recess with overlapping circular tool paths.
        vec2 cell=xy*5.;
        cell.x+=.5*mod(floor(cell.y),2.);
        vec2 d=fract(cell)-.5;
        float mill=1.-smoothstep(.7,3.,length(fwidth(d))*108.);
        color*=.112+.031*mill*sin(length(d)*108.)+.065*dot(normalize(d+.001),L.xy);
      }
      if(finish==5) color=base*(.7+.25*dot(N,L));
      if(finish==6){
        float edge=1.-abs(dot(N,V));
        color+=base*(.086+.78*pow(edge,2.2));
        color+=vec3(.81,.9,1.)*pow(max(0.,dot(N,H)),96.)*1.6;
      }
      if(p.z<-.09) color*=.48+.35*smoothstep(-.37,-.09,p.z);
      if(p.z<.077&&length(xy+vec2(0.,1.02))<.913){
        vec2 hole=xy+vec2(0.,1.02);
        float wall=1.-smoothstep(.55,.9,length(hole-.057*L.xy));
        float shade=.21+.79*wall;
        if(p.z<.04){
          float bridge=abs(hole.y+.35-.075*abs(hole.x));
          shade*=.13+.87*smoothstep(.07,.19,bridge);
        }
        if(p.z<-.13){
          shade*=.24+.76*smoothstep(.02,.061,abs(length(hole-vec2(-.34,.098))-.41));
          shade*=.25+.75*smoothstep(.02,.061,abs(length(hole-vec2(.37,.098))-.26));
        }
        color*=shade;
      }
    }
    gl_FragColor=vec4(color,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export function studio(size) {
  const hands={value:new A.Vector3()}, lamp={value:0}, dialColor={value:new A.Color()};
  const noiseMap={value:grain()},ink={value:facePrint(size)};
  function material(hex,softness=.05,finish=0) {
    return new A.ShaderMaterial({vertexShader,fragmentShader,side:A.DoubleSide,
      uniforms:{hands,lamp,dialColor,ink,noiseMap,base:{value:new A.Color(hex)},softness:{value:softness},finish:{value:finish}},
      transparent:finish===3,depthWrite:finish!==3});
  }
  return {hands,lamp,dialColor,
    dial:material(0,.2,1), leather:material(0x322220,.18,2), crystal:material(0,.1,3),
    plate:material(0x9aa7b2,.36,4), gold:material(0xffc077,.068), satin:material(0xe3ab69,.27),
    steel:material(0xd1d7dd,.056), silver:material(0xc6c8ca,.3), navy:material(0x183865,.14,6),
    dark:material(0x242123,.18), ruby:material(0xe41041,.036,6), red:material(0xf64a28,.03,5),
    silk:material(0xb58f61,.2,5), lume:material(0xf2ebd6,.1,5)};
}
