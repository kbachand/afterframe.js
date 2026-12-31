// Filter comparison results, never the depth values. The GPU sampler stays
// nearest so all four tests have defined semantics on WebGL 2 implementations.
export const shadowCompareGLSL = `
float afShadowLinear(highp sampler2DShadow atlas, highp vec3 p){
  highp vec2 size=vec2(textureSize(atlas,0));
  highp vec2 q=p.xy*size-.5;
  highp vec2 f=fract(q);
  // One texel center and literal offsets keep the original wrap and clamp rules.
  highp vec3 c=vec3((floor(q)+.5)/size,p.z);
  float a=textureLod(atlas,c,0.);
  float b=textureLodOffset(atlas,c,0.,ivec2(1,0));
  float c01=textureLodOffset(atlas,c,0.,ivec2(0,1));
  float d=textureLodOffset(atlas,c,0.,ivec2(1,1));
  return mix(mix(a,b,f.x),mix(c01,d,f.x),f.y);
}
`;

// These anchors form the application shader ABI. Material extensions patch
// source before expansion, so a depth pass can share the animated silhouette.
const vertexShader = `
#include <common>
out vec3 vViewPosition;
out vec3 afNormal;
out vec3 afWorld;
out vec3 vColor;
out vec2 vUv;
out float vFogDepth;
uniform float size;
uniform float afPointScale;
void main(){
  #include <uv_vertex>
  #include <beginnormal_vertex>
  #include <begin_vertex>
    vec3 afLocalNormal=objectNormal;
    #ifdef USE_INSTANCING
      mat3 afAxes=mat3(instanceMatrix);
      afLocalNormal=afAxes*(afLocalNormal/max(vec3(.0000001),vec3(dot(afAxes[0],afAxes[0]),dot(afAxes[1],afAxes[1]),dot(afAxes[2],afAxes[2]))));
    #endif
  #include <project_vertex>
  #include <worldpos_vertex>
  afWorld=worldPosition.xyz;
  vViewPosition=-mvPosition.xyz;
  vFogDepth=-mvPosition.z;
  afNormal=normalize(normalMatrix*afLocalNormal);
  vColor=vec3(1.);
  #ifdef USE_COLOR
    vColor=color.rgb;
  #endif
  #ifdef AF_INSTANCE_COLOR
    vColor*=instanceColor;
  #endif
  #ifdef AF_POINTS
    gl_PointSize=clamp(size*afPointScale/max(.001,-mvPosition.z),1.,256.);
  #endif
}`;

const lightLoop = `
#if defined(AF_STOCK_LIGHTING) || defined(AF_SHARED_BRDF)
  // The view half of correlated Smith masking is constant across lights.
  // Compute this after all map and normal sampling, once per fragment.
  material.viewCos=max(.0005,dot(geometryNormal,geometryViewDir));
  float afAlpha=max(.003,material.rough*material.rough);
  material.alpha2=afAlpha*afAlpha;
  #ifdef AF_SPECULAR_AA
    material.alpha2=min(1.,material.alpha2+afNormalVariance);
  #endif
  material.viewMask=sqrt(material.viewCos*material.viewCos*(1.-material.alpha2)+material.alpha2);
#endif
#if NUM_DIR_LIGHTS > 0
  for(int afLightIndex=0;afLightIndex<NUM_DIR_LIGHTS;++afLightIndex){
    AfLight directionalLight=directionalLights[afLightIndex],directLight;
    getDirectionalLightInfo( directionalLight, directLight );
    #ifdef AF_STOCK_LIGHTING
      if(dot(geometryNormal,directLight.direction)<=0.)continue;
    #endif
    #ifdef USE_SHADOWMAP
      if(afLightIndex==0&&afReceive) directLight.color*=getShadow( directionalShadowMap, afWorld, dot(geometryNormal,directLight.direction) );
    #endif
    RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  }
#endif
#if AF_LOCAL > 0
  for(int j=0;j<AF_LOCAL;j++){
    vec3 delta=afLamps[j].xyz-geometryPosition;
    float d=max(length(delta),.045),radius=afLamps[j].w;
    #ifdef AF_STOCK_LIGHTING
      // Reject both kinds of zero contribution before normalizing or shading.
      // Distance is strictly positive and an unlimited light has radius zero.
      if((radius>0. && d>=radius)||dot(geometryNormal,delta)<=0.)continue;
    #elif defined(AF_BOUNDED_LIGHTS)
      if(radius>0. && d>=radius)continue;
    #endif
    vec3 afDirection=delta/d;
    // Most emitters are inverse square. Keep arbitrary falloff available
    // without three general-purpose powers per pixel for a bounded light.
    float decay=afEmission[j].w;
    float atten=1./max(.03,decay==2.?d*d:pow(d,decay));
    if(radius>0.){
      float ratio=d/radius;
      float q=ratio*ratio;
      float fade=max(0.,1.-q*q);
      atten*=fade*fade;
    }
    if(afCone[j].w>-.999)atten*=smoothstep(afCone[j].w,afSpread[j],dot(-afDirection,afCone[j].xyz));
    #ifdef AF_BOUNDED_LIGHTS
      if(atten==0.)continue;
    #endif
    AfLight source=AfLight(afDirection,afEmission[j].rgb*atten);
    #ifdef AF_FINITE_POINTS
      float spread=afCone[j].w < -1. ? min(.25,afSpread[j]/(d*d)) : 0.;
      afDirectResponse(source,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight,spread);
    #else
      RE_Direct(source,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
    #endif
  }
#endif`;

const surface = `
#include <common>
in vec3 vViewPosition,afNormal,afWorld,vColor;
in vec2 vUv;
in float vFogDepth;
uniform vec3 diffuse,emissive;
uniform float opacity,alphaTest,roughness,metalness,clearcoat,sheen,transmission,ior,envMapIntensity;
uniform vec3 sheenColor,specularColor;uniform float sheenRoughness,clearcoatRoughness,specularIntensity;
uniform sampler2D map,bumpMap,normalMap,roughnessMap,emissiveMap,metalnessMap,alphaMap,aoMap;
uniform mat3 afMapMatrix,afBumpMatrix;
uniform vec2 normalScale;
uniform float bumpScale;
uniform vec3 afGround,afSky,afAmbient;
uniform vec3 fogColor;
uniform float fogDensity,fogNear,fogFar;
struct AfLight {vec3 direction;vec3 color;};
struct AfResponse {vec3 directDiffuse;vec3 directSpecular;vec3 indirectDiffuse;vec3 indirectSpecular;};
struct AfSurface {
  vec3 base;vec3 f0;float rough;vec3 sheenColor;float sheenRoughness;float clearcoat;float clearcoatRoughness;
  #if defined(AF_STOCK_LIGHTING) || defined(AF_SHARED_BRDF)
    float viewCos;float alpha2;float viewMask;
  #endif
};
#if NUM_DIR_LIGHTS > 0
uniform AfLight directionalLights[NUM_DIR_LIGHTS];
#endif
#if AF_LOCAL > 0
uniform vec4 afLamps[AF_LOCAL],afEmission[AF_LOCAL],afCone[AF_LOCAL];
uniform float afSpread[AF_LOCAL];
#endif
#ifdef USE_SHADOWMAP
uniform sampler2DShadow directionalShadowMap;
uniform mat4 afShadowClip;
uniform vec3 afShadowSettings;
uniform bool afReceive;
#ifdef AF_LINEAR_SHADOW
${shadowCompareGLSL}
#endif
float getShadow(sampler2DShadow atlas,vec3 world,float NoL){
  vec4 clip=afShadowClip*vec4(world,1.);
  vec3 p=clip.xyz/clip.w*.5+.5;
  if(any(lessThan(p,vec3(0.)))||any(greaterThan(p,vec3(1.))))return 1.;
  p.z+=afShadowSettings.y-max(0.,1.-NoL)*afShadowSettings.z;
  vec2 o=afShadowSettings.xx*.55;
  // A zero radius collapses the four locations to one. This is uniform
  // across the draw and keeps soft comparisons at sub-texel precision.
  #ifdef AF_LINEAR_SHADOW
  if(o.x==0.)return afShadowLinear(atlas,p);
  return .25*(afShadowLinear(atlas,p+vec3(o,0.))+afShadowLinear(atlas,p-vec3(o,0.))+
    afShadowLinear(atlas,p+vec3(o.x,-o.y,0.))+afShadowLinear(atlas,p+vec3(-o.x,o.y,0.)));
  #else
  if(o.x==0.)return texture(atlas,p);
  return .25*(texture(atlas,p+vec3(o,0.))+texture(atlas,p-vec3(o,0.))+
    texture(atlas,p+vec3(o.x,-o.y,0.))+texture(atlas,p+vec3(-o.x,o.y,0.)));
  #endif
}
#endif
#ifdef USE_TRANSMISSION
uniform sampler2D afOpaque;
uniform vec2 afViewport;
#endif
void getDirectionalLightInfo(AfLight source,out AfLight light){light=source;}
#ifdef AF_SPECULAR_AA
float afNormalVariance=0.;
#endif
// GGX with a correlated Smith masking term and Schlick Fresnel.
void afDirectResponse(AfLight light,vec3 pos,vec3 n,vec3 v,vec3 coat,AfSurface s,inout AfResponse sum,float sourceVariance){
  vec3 l=light.direction;
  float nl=clamp(dot(n,l),0.,1.);
  #ifdef AF_SHARED_BRDF
    if(nl==0.)return;
  #endif
  vec3 h=normalize(l+v);
  float nh=clamp(dot(n,h),0.,1.),vh=clamp(dot(v,h),0.,1.);
  #if defined(AF_STOCK_LIGHTING) || defined(AF_SHARED_BRDF)
    float nv=s.viewCos,a2=s.alpha2,viewMask=s.viewMask;
  #else
    // Extensions may supply different normals and surfaces for every light.
    float nv=max(.0005,dot(n,v)),a=max(.003,s.rough*s.rough),a2=a*a;
    #ifdef AF_SPECULAR_AA
      a2=min(1.,a2+afNormalVariance);
    #endif
    float viewMask=sqrt(nv*nv*(1.-a2)+a2);
  #endif
  #ifdef AF_FINITE_POINTS
    // Convolve the specular lobe with the apparent width of the emitter.
    // Only the local GGX terms change. Diffuse and reach stay independent.
    if(sourceVariance>0.){
      a2=min(1.,a2+sourceVariance);
      viewMask=sqrt(nv*nv*(1.-a2)+a2);
    }
  #endif
  float k=(nh*a2-nh)*nh+1.;
  #if defined(AF_SPECULAR_AA) || defined(AF_FINITE_POINTS)
    // The stock denominator clips mirror-like peaks below this width.
    // Widen that floor too, keeping only the fraction of the added lobe
    // supported by the original peak. Otherwise a distant glint can brighten.
    const float afFloor=sqrt(.0000001/PI);
    float variance=sourceVariance;
    #ifdef AF_SPECULAR_AA
      variance+=afNormalVariance;
    #endif
    float clipped=max(0.,1.-(a2-variance)/afFloor);
    float width=max(k,afFloor+variance);
    float d=(a2-variance*clipped*clipped)/(PI*width*width);
  #else
    float d=a2/max(.0000001,PI*k*k);
  #endif
  float g=.5/max(.0001,nl*viewMask+nv*sqrt(nl*nl*(1.-a2)+a2));
  vec3 f=mix(s.f0,vec3(1.),pow(1.-vh,5.));
  vec3 incoming=light.color*nl;
  sum.directDiffuse+=incoming*s.base*(1.-f)/PI;
  sum.directSpecular+=incoming*f*d*g;
}
void RE_Direct(AfLight light,vec3 pos,vec3 n,vec3 v,vec3 coat,AfSurface s,inout AfResponse sum){
  afDirectResponse(light,pos,n,v,coat,s,sum,0.);
}
void main(){
  #ifdef AF_SPECULAR_AA
    // Differentiate before cutouts and normal maps. Taking derivatives of
    // the bump-mapped normal would require undefined second derivatives.
    vec3 afSmoothNormal=normalize(afNormal);
    vec3 afNX=dFdx(afSmoothNormal),afNY=dFdy(afSmoothNormal);
    // Twice the variance across a unit box filter, bounded at grazing angles.
    afNormalVariance=min(.0625,(dot(afNX,afNX)+dot(afNY,afNY))*(1./6.));
  #endif
  vec2 vMapUv=(afMapMatrix*vec3(vUv,1.)).xy;
  vec2 vBumpMapUv=(afBumpMatrix*vec3(vUv,1.)).xy;
  vec2 vRoughnessMapUv=vMapUv;
  vec4 diffuseColor=vec4(diffuse,opacity);
  vec3 totalEmissiveRadiance=emissive;
  #include <map_fragment>
  #include <color_fragment>
  #include <alphamap_fragment>
  if(diffuseColor.a<alphaTest)discard;
  #include <roughnessmap_fragment>
  #include <metalnessmap_fragment>
  vec3 normal=normalize(afNormal);
  #ifdef AF_FLAT
    normal=normalize(cross(dFdx(-vViewPosition),dFdy(-vViewPosition)));
  #elif defined(DOUBLE_SIDED)
    normal*=gl_FrontFacing?1.:-1.;
  #elif defined(FLIP_SIDED)
    normal=-normal;
  #endif
  #include <normal_fragment_maps>
  #include <emissivemap_fragment>
  vec3 geometryNormal=normal,geometryViewDir=normalize(vViewPosition),geometryPosition=-vViewPosition,geometryClearcoatNormal=normal;
  AfResponse reflectedLight=AfResponse(vec3(0.),vec3(0.),vec3(0.),vec3(0.));
  AfSurface material;
  #include <lights_physical_fragment>
  vec3 nWorld=normal*mat3(viewMatrix),rWorld=reflect(-geometryViewDir,normal)*mat3(viewMatrix);
  float facing=clamp(dot(normal,geometryViewDir),0.,1.);
  #ifndef AF_SKIP_SKY
  vec3 afIrradiance=afAmbient+mix(afGround,afSky,clamp(nWorld.y*.5+.5,0.,1.));
  #else
  vec3 afIrradiance=afAmbient;
  #endif
  #include <irradiance_fragment>
  reflectedLight.indirectDiffuse=material.base*afIrradiance/PI;
  #ifndef AF_SKIP_SKY
  vec3 afReflection=mix(afGround,afSky,smoothstep(-.45,.67,rWorld.y))/PI;
  #else
  vec3 afReflection=vec3(0.);
  #endif
  float afExponent=mix(180.,2.,material.rough);
  #ifdef AF_SPECULAR_AA
    // Reflection angles change twice as fast as surface normals. Filter
    // the studio reflection over that footprint and preserve its integral.
    float afWidth=1.+2.*afNormalVariance*afExponent;
    float afPower=afExponent/afWidth;
    float afSoftbox=pow(max(dot(rWorld,normalize(vec3(-.48,.86,.22))),0.),afPower)*((afPower+1.)/(afExponent+1.));
  #else
    float afSoftbox=pow(max(dot(rWorld,normalize(vec3(-.48,.86,.22))),0.),afExponent);
  #endif
  afReflection+=vec3(1.6,1.5,1.42)*afSoftbox;
  vec3 afF=mix(material.f0,vec3(1.),pow(1.-facing,5.));
  reflectedLight.indirectSpecular=afReflection*afF*(1.-material.rough*.65)*envMapIntensity;
  #ifndef AF_SKIP_SHEEN
  vec3 sheenSpecularIndirect=sheen*material.sheenColor*pow(1.-facing,mix(4.,2.,material.sheenRoughness))*.32;
  #else
  vec3 sheenSpecularIndirect=vec3(0.);
  #endif
  #ifndef AF_SKIP_COAT
  vec3 clearcoatSpecularIndirect=material.clearcoat*afReflection*(1.-.52*material.clearcoatRoughness)*mix(.04,1.,pow(1.-facing,5.));
  #else
  vec3 clearcoatSpecularIndirect=vec3(0.);
  #endif
  #include <lights_fragment_begin>
  #include <lights_fragment_end>
  #include <aomap_fragment>
  vec3 totalDiffuse=reflectedLight.directDiffuse+reflectedLight.indirectDiffuse;
  vec3 totalSpecular=reflectedLight.directSpecular+reflectedLight.indirectSpecular;
  vec3 outgoingLight=totalDiffuse+totalSpecular+totalEmissiveRadiance+sheenSpecularIndirect+clearcoatSpecularIndirect;
  #ifdef AF_UNLIT
    outgoingLight=diffuseColor.rgb;
  #elif defined(AF_NORMAL)
    outgoingLight=normal*.5+.5;
  #elif defined(USE_TRANSMISSION)
    vec2 afRefract=normal.xy*(1.-1./max(1.,ior))*.055;
    vec3 afBehind=texture(afOpaque,clamp(gl_FragCoord.xy/afViewport+afRefract,.001,.999)).rgb;
    outgoingLight=mix(outgoingLight,afBehind*diffuseColor.rgb+totalSpecular,transmission);
  #endif
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <premultiplied_alpha_fragment>
}`;

const depth = `
#include <common>
in vec2 vUv;
in vec3 vViewPosition;
uniform float opacity,alphaTest;
uniform sampler2D map,alphaMap;
void main(){
  vec4 diffuseColor=vec4(1.,1.,1.,opacity);
  vec2 vMapUv=vUv;
  #include <map_fragment>
  #include <alphamap_fragment>
  if(diffuseColor.a<alphaTest)discard;
  gl_FragColor=vec4(vec3(gl_FragCoord.z),1.);
}`;
export const screenVertex='out vec2 afScreen;void main(){afScreen=uv;gl_Position=vec4(position.xy,0.,1.);}';
export const ShaderLib={
  standard:{vertexShader,fragmentShader:surface,uniforms:{}},
  physical:{vertexShader,fragmentShader:surface,uniforms:{}},
  normal:{vertexShader,fragmentShader:surface,uniforms:{}},
  depth:{vertexShader,fragmentShader:depth,uniforms:{}},
  background:{vertexShader:screenVertex,fragmentShader:'in vec2 afScreen;uniform sampler2D t2D;void main(){gl_FragColor=texture(t2D,afScreen);\n#include <colorspace_fragment>\n}',uniforms:{t2D:{value:null}}}
};

// Encode a direction on a square in [-1,1]. Both poles and the signed
// axes use the same zero convention on CPU and GPU.
const floatView=Object.getPrototypeOf(Float32Array.prototype);
const outputType=Object.getOwnPropertyDescriptor(floatView,Symbol.toStringTag).get;
const outputLength=Object.getOwnPropertyDescriptor(floatView,'length').get;
function requireDirectionOutput(out,size) {
  if(Array.isArray(out)){
    if(out.length>=size)return;
  }else if(ArrayBuffer.isView(out)){
    const kind=outputType.call(out);
    if((kind==='Float32Array'||kind==='Float64Array')&&outputLength.call(out)>=size)return;
  }
  throw new TypeError('Expected '+size+' writable output components');
}
export function encodeOctahedral(x,y,z,out) {
  if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))throw new TypeError('Expected finite coordinates');
  requireDirectionOutput(out,2);
  const sum=Math.abs(x)+Math.abs(y)+Math.abs(z);
  if(!(sum>0&&Number.isFinite(sum)))throw new RangeError('Expected a finite nonzero direction');
  const u=x/sum,v=y/sum;
  out[0]=z<0?(x<0?-1:1)*(1-Math.abs(v)):u;
  out[1]=z<0?(y<0?-1:1)*(1-Math.abs(u)):v;
  return out;
}
export function decodeOctahedral(u,v,out) {
  if(!Number.isFinite(u)||!Number.isFinite(v))throw new TypeError('Expected finite coordinates');
  if(Math.abs(u)>1||Math.abs(v)>1)throw new RangeError('Expected coordinates in [-1, 1]');
  requireDirectionOutput(out,3);
  const z=1-Math.abs(u)-Math.abs(v);
  const x=z<0?(u<0?-1:1)*(1-Math.abs(v)):u;
  const y=z<0?(v<0?-1:1)*(1-Math.abs(u)):v;
  const invLength=1/Math.sqrt(x*x+y*y+z*z);
  out[0]=x*invLength;out[1]=y*invLength;out[2]=z*invLength;
  return out;
}
export const ShaderChunk={
  octahedral:`
    vec2 afOctEncode(vec3 d){
      float norm=dot(abs(d),vec3(1.));
      vec2 p=d.xy/(norm>0.?norm:1.);
      return d.z<0.?(1.-abs(p.yx))*mix(vec2(-1.),vec2(1.),step(vec2(0.),d.xy)):p;
    }
    vec3 afOctDecode(vec2 p){
      vec3 n=vec3(p,1.-abs(p.x)-abs(p.y));
      n.xy-=mix(vec2(-1.),vec2(1.),step(vec2(0.),n.xy))*max(-n.z,0.);
      return normalize(n);
    }
  `,
  irradiance_fragment:'',common:'',packing:`
    // Inverse of the perspective depth mapping, with -Z pointing forward.
    float perspectiveDepthToViewZ(float depth, float nearPlane, float farPlane) {
      return -(nearPlane * farPlane) / mix(farPlane, nearPlane, depth);
    }
  `,uv_vertex:'vUv=uv;',
  beginnormal_vertex:'vec3 objectNormal=normal;',
  begin_vertex:'vec3 transformed=position;',
  project_vertex:`
    vec4 afLocal=vec4(transformed,1.);
    #ifdef USE_INSTANCING
      afLocal=instanceMatrix*afLocal;
    #endif
    vec4 mvPosition=modelViewMatrix*afLocal;
    gl_Position=projectionMatrix*mvPosition;`,
  worldpos_vertex:'vec4 worldPosition=modelMatrix*afLocal;',
  map_fragment:'#ifdef USE_MAP\n diffuseColor*=texture(map,vMapUv);\n#endif',
  color_fragment:'diffuseColor.rgb*=vColor;',
  alphamap_fragment:'#ifdef USE_ALPHAMAP\n diffuseColor.a*=texture(alphaMap,vMapUv).g;\n#endif',
  roughnessmap_fragment:'float roughnessFactor=roughness;\n#ifdef USE_ROUGHNESSMAP\n roughnessFactor*=texture(roughnessMap,vRoughnessMapUv).g;\n#endif',
  metalnessmap_fragment:'float metalnessFactor=metalness;\n#ifdef USE_METALNESSMAP\n metalnessFactor*=texture(metalnessMap,vMapUv).b;\n#endif',
  normal_fragment_maps:`
    #if defined(USE_NORMALMAP)||defined(USE_BUMPMAP)
      vec3 afX=dFdx(-vViewPosition),afY=dFdy(-vViewPosition);
      vec3 afDx=cross(afY,normal),afDy=cross(normal,afX);
      #ifdef USE_NORMALMAP
        vec2 du=dFdx(vMapUv),dv=dFdy(vMapUv);
        vec3 tx=afDx*du.x+afDy*dv.x,ty=afDx*du.y+afDy*dv.y;
        vec3 texNormal=texture(normalMap,vMapUv).xyz*2.-1.;
        normal=normalize(normal*texNormal.z+(tx*normalScale.x*texNormal.x+ty*normalScale.y*texNormal.y)*inversesqrt(max(1e-20,max(dot(tx,tx),dot(ty,ty)))));
      #else
        float h=texture(bumpMap,vBumpMapUv).r*bumpScale;
        float afDet=dot(afX,afDx);
        normal=normalize(normal-sign(afDet)*(dFdx(h)*afDx+dFdy(h)*afDy)/max(abs(afDet),1e-12));
      #endif
    #endif`,
  emissivemap_fragment:'#ifdef USE_EMISSIVEMAP\n totalEmissiveRadiance*=texture(emissiveMap,vMapUv).rgb;\n#endif',
  lights_physical_fragment:`
    material.sheenColor=sheenColor;material.sheenRoughness=sheenRoughness;
    material.clearcoat=clearcoat;material.clearcoatRoughness=clearcoatRoughness;
    material.rough=clamp(roughnessFactor,.045,1.);
    material.base=diffuseColor.rgb*(1.-metalnessFactor);
    material.f0=mix(specularColor*specularIntensity*pow((ior-1.)/(ior+1.),2.),diffuseColor.rgb,metalnessFactor);`,
  lights_fragment_begin:lightLoop,lights_fragment_end:'',
  aomap_fragment:'#ifdef USE_AOMAP\n reflectedLight.indirectDiffuse*=texture(aoMap,vMapUv).r;\n#endif',
  opaque_fragment:'gl_FragColor=vec4(outgoingLight,diffuseColor.a);',
  fog_fragment:`
    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float afFog=1.-exp(-fogDensity*fogDensity*vFogDepth*vFogDepth);
      #else
        float afFog=smoothstep(fogNear,fogFar,vFogDepth);
      #endif
      gl_FragColor.rgb=mix(gl_FragColor.rgb,fogColor,afFog);
    #endif`,
  tonemapping_fragment:'#ifdef AF_TONEMAP\n gl_FragColor.rgb=afFilmic(gl_FragColor.rgb);\n#endif',
  colorspace_fragment:'#ifdef AF_OUTPUT\n gl_FragColor.rgb=afEncode(gl_FragColor.rgb);\n#endif',
  premultiplied_alpha_fragment:'#ifdef PREMULTIPLIED_ALPHA\n gl_FragColor.rgb*=gl_FragColor.a;\n#endif'
};
// Only specialize unmodified engine sources. Extension chunks can change
// alpha, the light response, material weights or the meaning of a slot.
const defaults = Object.entries(ShaderChunk);
function stockEnvironment(material) {
  return Object.entries(material.defines ?? {}).every(([k,v]) => (k==='STANDARD'||k==='PHYSICAL') && v==='') &&
    defaults.every(([k,v]) => ShaderChunk[k] === v);
}
export function stockStages(recipe, material) {
  return recipe.vertexShader === vertexShader && recipe.fragmentShader === surface &&
    !Object.keys(recipe.uniforms).length && stockEnvironment(material);
}

// A fragment extension can add ordinary controls without changing which
// transforms the stock vertex stage reads. Reject new chunks, slot symbols,
// macro construction and line splicing. Custom cells still upload in full.
const slotAccess = /af(?:Views|Worlds|Normals|TransformSlot)|AF_TRANSFORM_SLOTS|\\|#(?!\s*(?:include|if|ifdef|ifndef|elif|else|endif)\b)/;
export function slotSafeFragment(recipe, material) {
  return recipe.vertexShader === vertexShader && !slotAccess.test(recipe.fragmentShader) &&
    Reflect.ownKeys(ShaderChunk).length === defaults.length && stockEnvironment(material);
}
const shared=`
precision highp float;
precision highp int;
precision highp sampler2DShadow;
#define PI 3.141592653589793
#define PI2 6.283185307179586
#define saturate(x) clamp(x,0.,1.)
#define texture2D texture
uniform mat4 viewMatrix,projectionMatrix,modelMatrix,modelViewMatrix;
uniform mat3 normalMatrix;
uniform vec3 cameraPosition;
float pow2(float x){return x*x;}
float pow4(float x){return x*x*x*x;}
vec3 inverseTransformDirection(vec3 d,mat4 m){return normalize(d*mat3(m));}
vec3 transformDirection(vec3 d,mat4 m){return normalize(mat3(m)*d);}
`;
const vs=`
#define attribute in
#ifdef AF_TRANSFORM_SLOTS
  in float afTransformSlot;
  uniform mat4 afViews[AF_TRANSFORM_SLOTS], afWorlds[AF_TRANSFORM_SLOTS];
  uniform mat3 afNormals[AF_TRANSFORM_SLOTS];
  #define modelViewMatrix afViews[int(afTransformSlot)]
  #define modelMatrix afWorlds[int(afTransformSlot)]
  #define normalMatrix afNormals[int(afTransformSlot)]
#endif
#define varying out
in vec3 position,normal;
in vec2 uv;
#ifdef USE_COLOR
in vec3 color;
#endif
#ifdef USE_INSTANCING
in mat4 instanceMatrix;
#endif
#ifdef AF_INSTANCE_COLOR
in vec3 instanceColor;
#endif
`;
const fs=`
#define varying in
out vec4 afResult;
#define gl_FragColor afResult
uniform float toneMappingExposure;
float luminance(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
vec3 afFilmic(vec3 x){
  x=max(vec3(0.),x*toneMappingExposure*.81);
  return clamp(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14),0.,1.);
}
vec3 afEncode(vec3 c){return mix(1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,12.92*c,lessThanEqual(c,vec3(.0031308)));}
vec4 linearToOutputTexel(vec4 c){return vec4(afEncode(c.rgb),c.a);}
`;
const affineVs=vs.replace('in mat4 instanceMatrix;', 'in mat4x3 instanceMatrix;');
export function stageSource(src,defines,vertex,affine=false){
  const expanded=src.replace(/#include\s*<([A-Za-z0-9_]+)>/g,(_,key)=>{
    if(!Object.hasOwn(ShaderChunk,key))throw Error('Unknown shader extension '+key);
    return '\n'+ShaderChunk[key]+'\n';
  });
  return '#version 300 es\n'+defines+shared+(vertex?(affine?affineVs:vs):fs)+expanded;
}
