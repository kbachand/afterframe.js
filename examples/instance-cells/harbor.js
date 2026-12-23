import {Scene,AdditiveBlending, Color, InstancedMesh, MeshBasicMaterial, Mesh, PlaneGeometry, ShaderMaterial, WebGLRenderTarget} from '../../src/engine/index.js';
import {skyGLSL} from './sky.js';

// Position and dimensions come from the original transform, so regrouping
// into cells cannot change a floor, the lighting pattern or the haze.
const cityVertex = `
out vec3 world, face, local;
flat out vec3 size, tint, origin;
void main(){
  mat4 model=modelMatrix*instanceMatrix;
  world=(model*vec4(position,1.)).xyz;
  size=vec3(length(model[0].xyz),length(model[1].xyz),length(model[2].xyz));
  origin=model[3].xyz;
  face=normalize(mat3(model)*normal);
  local=(position+.5)*size;
  tint=pow(instanceColor,vec3(.454545));
  gl_Position=projectionMatrix*(viewMatrix*vec4(world,1.));
}`;

const cityFragment = `
in vec3 world,face,local;
flat in vec3 size,tint,origin;
float hash(vec2 p){
  vec3 a=fract(p.xyx*vec3(.1031,.1030,.0973));
  a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);
}
float band(float uv,float width,float aa){
  return 1.-smoothstep(width-aa,width+aa,abs(fract(uv)-.5));
}
void main(){
  vec3 toEye=normalize(cameraPosition-world);
  vec3 ray=reflect(-toEye,face);
  float dist=distance(world,cameraPosition);
  float topDown=smoothstep(5.,70.,abs(cameraPosition.y));
  float key=max(0., dot(face,normalize(vec3(.76,.24,-.54))));
  float hue=hash(origin.xz*21.91);
  float height=1.-exp(-world.y*.88);
  vec3 col=tint*(vec3(.26,.335,.48)+key*vec3(.93,.58,.32)+max(face.y,0.)*vec3(.26,.27,.32));
  col*=.65+.35*height;
#ifdef TOWER
  if(abs(face.y)<.5){
    float side=step(.5,abs(face.x));
    float width=mix(size.x,size.z,side);
    float style=hash(floor(origin.zx*17.));
    vec2 panes=max(vec2(2.),floor(vec2(width,size.y)/vec2(.052+hue*.022,.082+style*.023)));
    vec2 uv=vec2(mix(local.x,local.z,side)/width,local.y/size.y)*panes;
    vec2 aa=max(vec2(.008),min(vec2(.49),fwidth(uv)*.52));
    vec2 cell=floor(uv);
    vec2 seed=origin.xz*25.5+side*6.;
    float floorLight=hash(vec2(seed.x,cell.y));
    float room=hash(cell+seed);
    float bay=hash(floor(cell*vec2(.35,1.))+seed);
    float glass=band(uv.x,.38+.095*style,aa.x)*band(uv.y,.26+.19*hue,aa.y);
    float sill=band(uv.y+.45,.044,aa.y);
    float stripe=band(uv.x*.25,.026,aa.x*.25);
    float blinds=band(uv.y+.22,.090,aa.y);
    vec3 metal=mix(vec3(.098,.127,.18),tint*.68,.39)+vec3(.29,.21,.16)*key;
    float facing=pow(1.-clamp(dot(face,toEye),0.,1.),3.);
    float reflectedSun=pow(max(0.,dot(ray,normalize(vec3(.47,.17,-1.)))),8.);
    vec3 mirrored=mix(vec3(.025,.057,.101),vec3(.29,.43,.59),smoothstep(-.18,.58,ray.y));
    mirrored+=vec3(.68,.34,.16)*reflectedSun;
    mirrored+=vec3(.052,.035,.019)*hash(vec2(seed.x,cell.x));
    mirrored*=.36+.64*smoothstep(.1,4.8,world.y);
    vec3 pane=mix(mirrored,tint*.36,.32)*(1.+.4*facing);
    float lit=smoothstep(.53,.85,.32*floorLight+.34*bay+.34*room);
    // Neighboring towers catch the sunset differently. Skip the high-
    // frequency blinds when a whole floor is smaller than a pixel.
    float shade=hash(vec2(seed.y,floor(cell.x*.2)));
    pane+=vec3(.31,.207,.145)*pow(max(0.,ray.y+.24),2.)*(.26+.74*shade);
    float blindDepth=hash(cell.yx*12.3+seed);
    float cutoff=smoothstep(.04,.08,fract(uv.y)-.66*blindDepth);
    float interior=mix(1.-.57*cutoff, .79, smoothstep(.12,.33,aa.y));
    vec3 lamp=mix(vec3(1.,.64,.31),vec3(1.,.91,.73),bay);
    lamp=mix(lamp,vec3(.51,.78,1.),step(.89,floorLight));
    pane+=lamp*lit*(.58+.83*room)*(.8+.2*blinds)*interior;
    col=mix(metal*(.59+.35*sill+.21*stripe),pane,glass);
    float fin=band(uv.x*.333+.055,.051,aa.x*.333);
    float mullion=band(uv.x*.5,.046,aa.x*.5);
    col=mix(col,col*.41+vec3(.057,.065,.075),fin*step(style,.28)+mullion*step(.76,style));
    col+=.054*lit*lamp;
    // Pools of warm street illumination beneath shaded canopies.
    float street=exp(-8.*max(0.,world.y-.14));
    col+=vec3(.32,.145,.044)*street*(.2+.8*bay);
    col*=.83+.17*smoothstep(.0,.11,min(local.x+local.z,size.x+size.z-local.x-local.z));
    col*=.75+.25*smoothstep(.0,.25,local.y);
  }else col=tint*.39;
#elif defined(BEACON)
  col=tint*1.15;
#else
  // Amber uplighting on the two piers and the steelwork above the deck.
  float wash=max(0.,1.-abs(abs(world.x)-2.8)*2.7)*max(0.,1.-abs(world.z)*1.8);
  col+=tint*wash*vec3(.72,.39,.16)*(.35+.65*exp(-abs(world.y-.7)*1.1));
  col+=tint*vec3(.18,.12,.07)*max(0.,face.z);
  col*=.84+.16*smoothstep(.0,.38,world.y);
  if(face.y>.9 && size.x>18.){
    // Road markings and the amber spill from avenue and quay lights.
    vec2 street=vec2(abs(world.x)-5.08,abs(world.z));
    float pool=fract((abs(world.x)-5.38)/.59+.5)-.5;
    float foot=fract(world.z/.56+.5)-.5;
    float lights=exp(-7.*abs(street.y-.47)-4.*pool*pool)+exp(-9.*abs(street.x)-4.*foot*foot);
    float avenue=1.-smoothstep(.3,.42,street.y);
    col=mix(col*.69,vec3(.089,.112,.152),avenue);
    col+=vec3(.42,.211,.066)*lights;
    col+=vec3(.63,.47,.24)*band(street.y/.56,.008,.005)*avenue;
  }
  if(wash>0.)col+=vec3(.39,.168,.027)*wash*(.2+.8*pow(max(face.z,0.),2.));
#endif
  float farMist=1.-exp(-max(0.,dist-10.)*mix(.022,.0023,topDown));
  vec3 air=mix(vec3(.285,.344,.48),vec3(.695,.523,.505),smoothstep(-.68,.24,-toEye.x));
  gl_FragColor=vec4(mix(col,air,.91*farMist),1.);
}`;

export function architecture(kind){
  const m=new MeshBasicMaterial();
  m.onBeforeCompile=program=>{
    program.vertexShader=cityVertex;
    program.fragmentShader='#define '+kind+' 1\n'+cityFragment;
  };
  m.customProgramCacheKey=()=>kind;
  return m;
}

// Keep a single shared, depth-tested batch for light scattering. A lamp
// hidden behind a tower contributes nothing from that camera's point of view.
export function beaconGlow(lamps) {
  const emitters=lamps.filter(([m])=>{
    const e=m.elements;
    return Math.abs(e[12])<5.5 && Math.abs(e[14])<30 && e[5]>.009 && e[5]<.08;
  });
  const glows=new InstancedMesh(new PlaneGeometry(2,2), new ShaderMaterial({
    transparent:true,blending:AdditiveBlending,premultipliedAlpha:true,depthWrite:false,
    vertexShader:`out vec2 xy;flat out vec3 light;
      void main(){
        vec4 p=viewMatrix*modelMatrix*instanceMatrix[3];
        float r=clamp(length(instanceMatrix[0].xyz)*5.,.075,.24);
        p.xy+=position.xy*r;
        p.z+=min(.035,.21*r);
        gl_Position=projectionMatrix*p;
        xy=position.xy;
        light=instanceColor*(1.-smoothstep(14.,65.,-p.z));
      }`,
    fragmentShader:`in vec2 xy;flat in vec3 light;
      void main(){
        float r2=dot(xy,xy);
        float veil=.19*exp(-6.*r2)+.36*exp(-49.*r2);
        // In the RGBA8 output, add exact channel increments. This keeps
        // overlapping glints independent of blend-unit rounding order.
        gl_FragColor=vec4(floor(light*veil*255.+.5)/255.,0.);
      }`
  }),emitters.length);
  const tint=new Color();
  emitters.forEach(([matrix,color],i)=>{
    glows.setMatrixAt(i,matrix);
    glows.setColorAt(i,tint.set(color));
  });
  glows.frustumCulled=false;
  return glows;
}

const waterFragment=`
in vec2 uvScreen;
uniform sampler2D harbor;
${skyGLSL}
float portRandom(vec2 p){
  vec3 q=fract(p.xyx*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);
}
float ripple(vec2 p){
  vec2 i=floor(p),t=fract(p);
  t=t*t*(3.-2.*t);
  return mix(mix(portRandom(i),portRandom(i+vec2(1,0)),t.x),
             mix(portRandom(i+vec2(0,1)),portRandom(i+1.),t.x),t.y);
}
float wake(vec2 point,vec2 heading,float noise){
  float behind=-dot(point,heading);
  float extent=abs(dot(point,vec2(heading.y,-heading.x)));
  float edge=abs(extent-.11-.19*behind+.035*noise);
  float foam=1.-smoothstep(.0,.065+.02*behind,edge);
  float churn=(1.-smoothstep(.04,.22,extent))*smoothstep(.32,.52,behind);
  return (foam+.54*churn)*smoothstep(-.09,.24,behind)*(1.-smoothstep(.35,2.6,behind));
}
void main(){
  vec2 q=2.*uvScreen-1.;
  vec3 rd=normalize(vec3(q.x/projectionMatrix[0][0],q.y/projectionMatrix[1][1],-1.)*mat3(viewMatrix));
  if(rd.y>=0.){gl_FragColor=vec4(portSky(rd),1.);return;}
  vec3 reflected=vec3(rd.x,-rd.y,rd.z);
  vec2 position=cameraPosition.xz+rd.xz*min(400.,-cameraPosition.y/rd.y);
  float above=smoothstep(8.,65.,cameraPosition.y);
  vec2 p=position*mix(vec2(2.8,18.),vec2(.39,1.3),above);
  float n=ripple(p),n2=ripple(p*vec2(2.45,2.8)+n*.8);
  float n3=ripple(p*vec2(.34,.43)+n2*.25);
  float relief=.37*(n-.5)+.23*(n2-.5)+.4*(n3-.5);
  float strength=smoothstep(.0,.16,-rd.y)*(1.-.91*above);
  vec2 shift=vec2((n3-n2)*.005,relief*.085)*strength;
  vec2 st=vec2(uvScreen.x,1.-uvScreen.y)+shift;
  vec4 image=texture(harbor,st);
  reflected.y=max(.0001,reflected.y+shift.y);
  vec3 sky=portSky(normalize(reflected));
  vec3 reflection=image.rgb+sky*(1.-image.a);
  vec3 depth=vec3(.027,.081,.134)+vec3(.12,.14,.19)*n3;
  vec3 water=mix(depth,reflection,.84-.49*smoothstep(.03,.52,-rd.y));
  // Narrow highlights from sky breaks and the illuminated promenade.
  float glint=smoothstep(.56,.98,max(reflection.r,max(reflection.g,reflection.b)));
  water+=.22*glint*reflection+.094*relief;
  float delta=abs(atan(rd.x,-rd.z)-.008);
  water+=vec3(.92,.59,.27)*exp(-delta*delta*122.-12.*abs(rd.y))*(.2+.8*smoothstep(.015,.21,relief));
  vec3 air=mix(vec3(.47,.48,.625),vec3(1.,.72,.43),exp(-22.*delta*delta));
  water=mix(water,air,.54*exp(117.*rd.y)*(1.-image.a));
  float quayDistance=max(0.,5.-abs(position.x));
  float pocket=exp(-quayDistance*2.5)*step(abs(position.y+5.),35.)*step(abs(position.x),5.);
  water*=1.-pocket*.42;
  float foam=wake(position-vec2(-2.23,4.2),vec2(-.581,.814),n2)
            +wake(position-vec2(3.68,1.9),vec2(.758,.652),n2);
  water+=vec3(.44,.47,.53)*foam*(.08+.78*n*n);
  // The overview also sees the tidal flats beyond the developed quays.
  if(above>.01){
    vec2 outer=abs(position+vec2(0.,7.));
    float shelf=ripple(position*.15)*.57+ripple(position*.51)*.29+ripple(position*1.2)*.14;
    float gate=max(0.,outer.y-34.);
    float island=1.-smoothstep(.0,.28,length(max(vec2(0.),vec2(outer.x-33.,outer.y-37.)))-.8-9.*shelf);
    island*=smoothstep(4.,4.85,outer.x+gate*(.27-shelf*.82));
    vec3 scrub=mix(vec3(.026,.056,.084),vec3(.173,.237,.248),shelf);
    float coast=1.-smoothstep(.2,.86,island);
    water=mix(water*.66,scrub+.11*coast,island);
    water+=vec3(.19,.22,.21)*coast*(1.-coast)*n2;
  }
  gl_FragColor=vec4(water,1.);
}`;

export function createHarbor(){
  const target=new WebGLRenderTarget(1,1);
  const surface=new Mesh(new PlaneGeometry(2,2),new ShaderMaterial({
    uniforms:{harbor:{value:target.texture}},depthWrite:false,depthTest:false,
    vertexShader:`out vec2 uvScreen;
      void main(){uvScreen=position.xy*.5+.5;gl_Position=vec4(position.xy,1.,1.);}`,
    fragmentShader:waterFragment
  }));
  surface.frustumCulled=false;
  surface.renderOrder=-100;
  const film=new WebGLRenderTarget(1,1);
  const output=new Scene();
  const display=new Mesh(surface.geometry,new ShaderMaterial({
    uniforms:{film:{value:film.texture}},
    vertexShader:surface.material.vertexShader,
    depthTest:false,depthWrite:false,
    fragmentShader:`in vec2 uvScreen;
      uniform sampler2D film;
      void main(){
        // Resolve a bounded, single-sample render. The four bilinear taps
        // straddle the output pixel center even at nonintegral scale factors.
        vec2 d=.26*fwidth(uvScreen);
        vec3 a=texture(film,uvScreen+d).rgb;
        vec3 b=texture(film,uvScreen-d).rgb;
        vec3 c=texture(film,uvScreen+vec2(-d.x,d.y)).rgb;
        vec3 e=texture(film,uvScreen+vec2(d.x,-d.y)).rgb;
        vec3 col=(a+b+c+e)*.25;
        float luma=dot(col,vec3(.2126,.7152,.0722));
        vec2 p=uvScreen-.5;
        col*=.95+.12*smoothstep(.08,.65,luma);
        col*=1.-.23*dot(p,p);
        gl_FragColor=vec4(col,1.);
      }`
  }));
  display.frustumCulled=false;
  output.add(display);
  return {surface,target,film,output,dispose(){
    surface.geometry.dispose();surface.material.dispose();display.material.dispose();
    target.dispose();film.dispose();
  }};
}
