import {OutputPass} from './passes.js';

// A perspective lens in the final display transform. The signed defocus is
// affine in hardware depth, so even the tap loop needs no reconstruction of
// view-space positions. A single disk is shared by both sides of the lens.
const fragment=`
in vec2 afScreen;
uniform sampler2D afImage,afGlow;
uniform highp sampler2D lensDepth;
uniform float gain,scaleZ,biasZ,aperture,deadZone,limitPx,falloff,foreground;
uniform int taps;

void main(){
  vec4 source=texture(afImage,afScreen);
  vec2 pixel=1./vec2(textureSize(afImage,0));
  float coc=texture(lensDepth,afScreen).r*scaleZ+biasZ;
  float radius=min(limitPx,max(abs(coc)-deadZone,0.)*aperture*(coc<0.?foreground:1.));
  vec3 result=source.rgb;
  if(radius>.38){
    vec3 sum=result;
    float mass=1.;
    vec2 spoke=vec2(1.,0.);
    mat2 rotate=mat2(-.73736888,.67549029,-.67549029,-.73736888);
    for(int i=0;i<taps;i++){
      spoke=rotate*spoke;
      float d=sqrt((float(i)+.5)/float(taps));
      vec2 uv=clamp(afScreen+pixel*radius*d*spoke,.5*pixel,1.-.5*pixel);
      float other=textureLod(lensDepth,uv,0.).r*scaleZ+biasZ;
      // Prevent the opposite side of an occluding edge from leaking
      // through. For distant points also reject a much sharper silhouette.
      float coverage=smoothstep(.05,.8,(coc>=0.?other:-other)/abs(coc));
      vec4 sampleColor=textureLod(afImage,uv,0.);
      if(coverage>0.&&all(lessThan(abs(sampleColor.rgb),vec3(65505.)))){
        float w=coverage*(1.-abs(sampleColor.a-source.a));
        sum+=sampleColor.rgb*w;
        mass+=w;
      }
    }
    result=mix(result,sum/mass,smoothstep(.38,1.25,radius));
  }
  if(gain>0.)result+=gain*texture(afGlow,afScreen).rgb;
  vec2 axis=afScreen*2.-1.;
  result*=1.-falloff*smoothstep(.18,2.,dot(axis,axis));
  gl_FragColor=vec4(result,source.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));

// Use in place of OutputPass on a depth-textured EffectComposer. Distances
// are measured along the optical axis. Radii are in drawing-buffer pixels.
export class LensPass extends OutputPass {
  constructor(depthTexture){
    super();
    if(!depthTexture?.isDepthTexture)throw new TypeError('LensPass requires a DepthTexture');
    this.material.name='LensPass';
    this.material.fragmentShader=fragment;
    Object.assign(this.material.uniforms,{
      lensDepth:{value:depthTexture},scaleZ:{value:0},biasZ:{value:0},
      deadZone:{value:0},aperture:{value:0},limitPx:{value:0},
      foreground:{value:0},falloff:{value:0},taps:{value:12}
    });
  }
  focus(camera,distance,{aperture=12,radius=6,band=.05,foreground=.5,falloff=.1,taps=12}={}){
    const {near,far}=camera;
    if(!(near>0&&far>near&&Number.isFinite(far)&&Number.isFinite(distance))||camera.isOrthographicCamera)
      throw new RangeError('Expected a finite perspective camera and focus distance');
    // 1 - focus/z = 1 - focus/near + depth * focus * (1/near - 1/far)
    const z=clamp(distance,near,far);
    const u=this.material.uniforms;
    u.scaleZ.value=z*(1/near-1/far);
    u.biasZ.value=1-z/near;
    u.aperture.value=clamp(aperture,0,256);
    u.limitPx.value=clamp(radius,0,24);
    u.deadZone.value=clamp(band,0,1);
    u.foreground.value=clamp(foreground,0,1);
    u.falloff.value=clamp(falloff,0,1);
    u.taps.value=clamp(Math.round(taps),4,32);
    return this;
  }
}
