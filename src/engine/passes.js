import {planPassResolution} from '../capabilities.mjs';
import {Mesh,Scene,OrthographicCamera} from './graph.js';
import {Vector3,Vector2,Color} from './math.js';
import {SphereGeometry,PlaneGeometry} from './geometry.js';
import {ShaderMaterial, WebGLRenderTarget} from './appearance.js';
import {BackSide, HalfFloatType} from './constants.js';
import {screenVertex} from './shaders.js';

export class RoomEnvironment extends Scene {
  constructor(){super();this.horizon=new Color(.62,.59,.54);this.zenith=new Color(.97,1.01,1.12);}
  dispose(){this.clear();}
}

// Low-order diffuse irradiance from the authored sky and ground. The specular
// lobe uses a separate analytic area emitter, avoiding six cube captures.
export class EnvironmentProbe {
  // No cubemap render target or filtering shaders are required by this probe.
  isAnalytic = true;
  fromScene(scene,blur=.04){
    const u=scene.material?.uniforms;
    const daylight=u?.rayleigh?.value>2? .24 : 1;
    const top=scene.zenith?.clone()??new Color(.4,.62,.98).lerp(new Color(1,.38,.14),1-daylight);
    const base=scene.horizon?.clone()??new Color(.42,.34,.23);
    const probe=new WebGLRenderTarget(1,1,{depthBuffer:false});
    probe.texture.userData.irradiance={top,base,blur};return probe;
  }
  dispose(){this.disposed=true;}
}

export class Sky extends Mesh {
  constructor(){
    const uniforms={sunPosition:{value:new Vector3(0,1,0)},turbidity:{value:2},rayleigh:{value:1.6},mieCoefficient:{value:.004},mieDirectionalG:{value:.82}};
    super(new SphereGeometry(1,32,16),new ShaderMaterial({uniforms,side:BackSide,depthWrite:false,
      vertexShader:`varying vec3 vWorldPosition;
        void main(){vWorldPosition=(modelMatrix*vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position.z=gl_Position.w*.999999;}`,
      fragmentShader:`varying vec3 vWorldPosition;
        uniform vec3 sunPosition; uniform float rayleigh,turbidity,mieCoefficient,mieDirectionalG;
        void main(){
          vec3 view=normalize(vWorldPosition-cameraPosition),sun=normalize(sunPosition);
          float mu=clamp(dot(view,sun),-1.,1.),g=clamp(mieDirectionalG,0.,.98);
          float haze=(1.-g*g)/pow(max(.001,1.+g*g-2.*g*mu),1.5);
          float day=smoothstep(.005,.31,sun.y),v=clamp(view.y,0.,1.);
          vec3 horizon=mix(vec3(1.35,.45,.13),vec3(.76,.88,1.),day);
          vec3 zenith=mix(vec3(.095,.083,.23),vec3(.045,.23,.6),day);
          vec3 atmosphere=mix(horizon,zenith,1.-exp(-v*(1.5+rayleigh*.86)));
          vec3 sunTint=mix(vec3(1.,.42,.12),vec3(1.,.93,.72),day);
          atmosphere+=sunTint*(turbidity*mieCoefficient*haze+6.*smoothstep(.99989,.99997,mu));
          gl_FragColor=vec4(atmosphere,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`}));
    this.frustumCulled=false;this.renderOrder=-500;
  }
}
function screen(fragment,values={},toneMapped=false){
  const uniforms=Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value}]));
  return new ShaderMaterial({vertexShader:screenVertex,fragmentShader:'in vec2 afScreen;\n'+fragment,uniforms,depthTest:false,depthWrite:false,toneMapped});
}
export class RenderPass {
  constructor(scene,camera){this.scene=scene;this.camera=camera;this.enabled=true;}
  render(renderer,target){renderer.setRenderTarget(target);renderer.render(this.scene,this.camera);}
  dispose(){this.scene=this.camera=null;}
}
export class OutputPass {
  constructor(){
    this.enabled=true;
    this.material=screen(`uniform sampler2D afImage,afGlow;uniform float gain;
      void main(){vec4 base=texture(afImage,afScreen);if(gain>0.)base.rgb+=gain*texture(afGlow,afScreen).rgb;
        gl_FragColor=base;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,{afImage:null,afGlow:null,gain:0},true);
    this.material.name='OutputShader';
    this.quad=new Mesh(new PlaneGeometry(2,2),this.material);this.quad.frustumCulled=false;
    this.camera=new OrthographicCamera();
  }
  render(renderer,writeBuffer,readBuffer){
    this.material.uniforms.afImage.value=readBuffer.texture;
    this.material.uniforms.afGlow.value=readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen?null:writeBuffer);
    renderer.render(this.quad,this.camera);
  }
  dispose(){this.quad.geometry.dispose();this.material.dispose();}
}
const target=()=>new WebGLRenderTarget(1,1,{depthBuffer:false,type:HalfFloatType});
const blurSource=`uniform sampler2D source;uniform vec2 axis;
  void main(){
    vec3 sum=texture(source,afScreen).rgb*.227028;
    sum+=(texture(source,afScreen+axis*1.384615).rgb+texture(source,afScreen-axis*1.384615).rgb)*.316216;
    sum+=(texture(source,afScreen+axis*3.230769).rgb+texture(source,afScreen-axis*3.230769).rgb)*.07027;
    gl_FragColor=vec4(sum,1.);
  }`;
export class GlowPass {
  constructor(resolution,strength=1,radius=.25,threshold=1){
    Object.assign(this,{strength,radius,threshold,enabled:true});
    this.renderTargetBright=target();
    this.renderTargetsHorizontal=Array.from({length:3},target);
    this.renderTargetsVertical=Array.from({length:3},target);
    this.materialHighPassFilter=screen(`uniform sampler2D source;uniform float threshold,smoothWidth;
      void main(){vec4 texel=texture(source,afScreen);float v = luminance( texel.xyz );
        gl_FragColor=vec4(texel.rgb*smoothstep(threshold,threshold+smoothWidth,v),1.);}`,
    {source:null,threshold,smoothWidth:.1});
    this.highPassUniforms=this.materialHighPassFilter.uniforms;
    this.separableBlurMaterials=[screen(blurSource,{source:null,axis:new Vector2()})];
    this.compositeMaterial=screen(`uniform sampler2D smallBlur,middleBlur,wideBlur;uniform float radius;
      void main(){gl_FragColor=vec4(mix(texture(smallBlur,afScreen).rgb,texture(wideBlur,afScreen).rgb,radius)*.63+texture(middleBlur,afScreen).rgb*.37,1.);}`,
    {smallBlur:null,middleBlur:null,wideBlur:null,radius});
    this.setSize(resolution.x,resolution.y);
  }
  setSize(w,h){
    for(let i=0;i<this.renderTargetsHorizontal.length;i++){
      w=Math.max(1,Math.round(w/2));h=Math.max(1,Math.round(h/2));
      if(!i)this.renderTargetBright.setSize(w,h);
      this.renderTargetsHorizontal[i].setSize(w,h);this.renderTargetsVertical[i].setSize(w,h);
    }
  }
  run(draw,input){
    const high=this.renderTargetBright;
    this.highPassUniforms.threshold.value=this.threshold;this.highPassUniforms.source.value=input.texture;
    draw(this.materialHighPassFilter,high);
    let prev=high;const blur=this.separableBlurMaterials[0],u=blur.uniforms;
    for(let i=0;i<this.renderTargetsHorizontal.length;i++){
      const x=this.renderTargetsHorizontal[i],y=this.renderTargetsVertical[i];
      u.source.value=prev.texture;u.axis.value.set(1/x.width,0);draw(blur,x);
      u.source.value=x.texture;u.axis.value.set(0,1/y.height);draw(blur,y);prev=y;
    }
    const mix=this.compositeMaterial.uniforms,[small,mid,wide]=this.renderTargetsVertical;
    mix.smallBlur.value=small.texture;mix.middleBlur.value=mid.texture;mix.wideBlur.value=wide.texture;mix.radius.value=this.radius;
    draw(this.compositeMaterial,high);return high.texture;
  }
  dispose(){for(const item of [this.renderTargetBright,...this.renderTargetsHorizontal,...this.renderTargetsVertical,this.materialHighPassFilter,...this.separableBlurMaterials,this.compositeMaterial])item.dispose();}
}
export class EffectComposer {
  constructor(renderer,buffer){
    this.renderer=renderer;this.readBuffer=buffer;this.writeBuffer=buffer.clone();this.passes=[];this.pixelRatio=renderer.getPixelRatio();
    this.width=buffer.width/this.pixelRatio;this.height=buffer.height/this.pixelRatio;
    this.quad=new Mesh(new PlaneGeometry(2,2),null);this.quad.frustumCulled=false;this.camera=new OrthographicCamera();
  }
  addPass(pass){this.passes.push(pass);pass.setSize?.(this.readBuffer.width,this.readBuffer.height);}
  setPixelRatio(r){this.setSize(this.width,this.height,r);}
  setSize(w,h,ratio=this.pixelRatio){this.pixelRatio=ratio;this.width=w;this.height=h;const {width:x,height:y}=this.renderer.limitPixels&&w>0&&h>0?
      planPassResolution(this.renderer.profile,w,h,this.pixelRatio,{samples:this.readBuffer.samples,hdr:this.readBuffer.texture.type===HalfFloatType}):
      {width:Math.max(1,Math.floor(w*this.pixelRatio)),height:Math.max(1,Math.floor(h*this.pixelRatio))};
    for(const item of [this.readBuffer,this.writeBuffer,...this.passes])item.setSize?.(x,y);}
  render(){
    const r=this.renderer,previous=r.getRenderTarget();let glow=null,gain=0;
    const draw=(mat,dest)=>{this.quad.material=mat;r.setRenderTarget(dest);r.render(this.quad,this.camera);};
    try{for(const pass of this.passes){
      if(!pass.enabled)continue;
      if(pass instanceof RenderPass)pass.render(r,this.readBuffer);
      else if(pass instanceof GlowPass){if(pass.strength>0){glow=pass.run(draw,this.readBuffer);gain=pass.strength;}}
      else if(pass instanceof OutputPass){const u=pass.material.uniforms;u.afImage.value=this.readBuffer.texture;u.afGlow.value=glow??this.readBuffer.texture;u.gain.value=gain;draw(pass.material,null);}
    }}finally{r.setRenderTarget(previous);}
  }
  dispose(){this.readBuffer.dispose();this.writeBuffer.dispose();this.quad.geometry.dispose();}
}
