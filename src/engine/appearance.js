import {Color,Vector2,Matrix3} from './math.js';
import {EventDispatcher} from './events.js';
import * as K from './constants.js';

function duplicate(value){
  if(value?.isTexture)return value;
  if(value?.clone)return value.clone();
  if(Array.isArray(value)||ArrayBuffer.isView(value))return value.slice();
  return value;
}
export const UniformsUtils={clone(uniforms){return Object.fromEntries(Object.entries(uniforms).map(([name,u])=>[name,{...u,value:duplicate(u.value)}]));}};
class Material extends EventDispatcher {
  constructor(type,opts={}){
    super();this.isMaterial=true;this['is'+type]=true;
    Object.assign(this,{type,name:'',version:0,color:new Color(0xffffff),emissive:new Color(0),emissiveIntensity:1,
      transparent:false,opacity:1,alphaTest:0,side:K.FrontSide,shadowSide:null,roughness:1,metalness:0,
      depthWrite:true,depthTest:true,colorWrite:true,visible:true,vertexColors:false,flatShading:false,
      solidCoverage:false,depthPrepass:false,boundedLights:false,sharedBRDF:false,specularAA:false,
      blending:K.NormalBlending,blendingEnabled:true,toneMapped:true,fog:true,polygonOffset:false,
      polygonOffsetFactor:0,polygonOffsetUnits:0,wireframe:false,normalScale:new Vector2(1,1),bumpScale:1,
      clearcoat:0,clearcoatRoughness:0,transmission:0,thickness:0,ior:1.5,envMapIntensity:1,
      iridescence:0,sheenRoughness:1,sheen:0,sheenColor:new Color(0),attenuationColor:new Color(0xffffff),
      specularColor:new Color(0xffffff),specularIntensity:1,defines:{},userData:{},map:null,alphaMap:null,
      normalMap:null,emissiveMap:null,bumpMap:null,roughnessMap:null,metalnessMap:null,aoMap:null,envMap:null});
    this.setValues(opts);
  }
  setValues(opts){for(const [key,v] of Object.entries(opts??{})){
    if(v===undefined)continue;
    if(this[key]?.isColor)this[key].set(v);
    else this[key]=v;
  }}
  set needsUpdate(v){if(v)this.version++;}
  onBeforeCompile(){}
  customProgramCacheKey(){return this.onBeforeCompile.toString();}
  copy(other){for(const [key,v] of Object.entries(other)){
    if(['id','uuid','listeners','onBeforeCompile','customProgramCacheKey'].includes(key))continue;
    if(key==='uniforms')this.uniforms=UniformsUtils.clone(v);
    else if(key==='userData'||key==='defines')this[key]={...v};
    else this[key]=duplicate(v);
  }return this;}
  clone(){return new this.constructor().copy(this);}
  dispose(){this.dispatchEvent({type:'dispose'});}
}
export class MeshStandardMaterial extends Material {constructor(opts){super('MeshStandardMaterial',opts);this.defines.STANDARD='';}}
export class MeshPhysicalMaterial extends MeshStandardMaterial {constructor(opts){super(opts);this.isMeshPhysicalMaterial=true;this.type='MeshPhysicalMaterial';this.defines.PHYSICAL='';}}
export class MeshBasicMaterial extends Material {constructor(opts){super('MeshBasicMaterial',opts);}}
export class LineBasicMaterial extends Material {constructor(opts){super('LineBasicMaterial',opts);}}
export class MeshDepthMaterial extends Material {constructor(opts){super('MeshDepthMaterial',opts);}}
export class MeshDistanceMaterial extends Material {constructor(opts){super('MeshDistanceMaterial',opts);}}
export class MeshNormalMaterial extends Material {constructor(opts){super('MeshNormalMaterial',opts);}}
export class PointsMaterial extends Material {constructor(opts){super('PointsMaterial',{size:1,sizeAttenuation:true,...opts});}}
export class ShaderMaterial extends Material {constructor(opts){super('ShaderMaterial',{uniforms:{},fog:false,extensions:{},...opts});}}

export class Texture extends EventDispatcher {
  constructor(image=null,mapping=K.UVMapping,wrapS=K.ClampToEdgeWrapping,wrapT=K.ClampToEdgeWrapping,magFilter=K.LinearFilter,minFilter=K.LinearMipmapLinearFilter,format=K.RGBAFormat,type=K.UnsignedByteType,anisotropy=1,colorSpace=''){
    super();Object.assign(this,{isTexture:true,name:'',image,mapping,wrapS,wrapT,magFilter,minFilter,format,type,anisotropy,colorSpace,flipY:true,
      version:0,generateMipmaps:true,premultiplyAlpha:false,unpackAlignment:4,offset:new Vector2(),center:new Vector2(),repeat:new Vector2(1,1),rotation:0,matrix:new Matrix3(),matrixAutoUpdate:true,userData:{}});
  }
  set needsUpdate(v){if(v)this.version++;}
  clone(){const out=new this.constructor();for(const k of Object.keys(this))if(!['id','uuid','listeners'].includes(k))out[k]=duplicate(this[k]);return out;}
  updateMatrix(){const {x,y}=this.center,s=Math.sin(this.rotation),c=Math.cos(this.rotation),u=this.repeat.x,v=this.repeat.y;
    this.matrix.set(u*c,u*s,x+this.offset.x-u*(c*x+s*y),-v*s,v*c,y+this.offset.y+v*(s*x-c*y),0,0,1);}
  dispose(){this.dispatchEvent({type:'dispose'});}
}
const typedArray=Object.getPrototypeOf(Uint8Array.prototype);
const typeName=Object.getOwnPropertyDescriptor(typedArray,Symbol.toStringTag).get;
const elements=Object.getOwnPropertyDescriptor(typedArray,'length').get;
export class DataTexture extends Texture {
  constructor(data,width=1,height=1,format=K.RGBAFormat,type=K.UnsignedByteType,mapping,wrapS,wrapT,magFilter=K.NearestFilter,minFilter=K.NearestFilter,anisotropy,colorSpace){
    super({data,width,height},mapping,wrapS,wrapT,magFilter,minFilter,format,type,anisotropy,colorSpace);
    this.isDataTexture=true;this.flipY=false;this.generateMipmaps=false;this.unpackAlignment=1;
  }
  // Announce a rectangle after writing its RGBA values into the backing
  // array. Every renderer tracks its own version of this shared texture.
  updateRegion(x,y,width,height){
    const image=this.image,data=image?.data;
    const kind=ArrayBuffer.isView(data)&&typeName.call(data);
    const supported=this.type===K.UnsignedByteType?(kind==='Uint8Array'||kind==='Uint8ClampedArray'):
      this.type===K.HalfFloatType&&(kind==='Uint16Array'||kind==='Float32Array');
    if(!supported||this.format!==K.RGBAFormat||!Number.isSafeInteger(image.width)||!Number.isSafeInteger(image.height)||
       image.width<1||image.height<1||elements.call(data)!==4*image.width*image.height){
      throw new TypeError('Expected a complete RGBA data texture');
    }
    if(!Number.isInteger(x)||!Number.isInteger(y)||!Number.isInteger(width)||!Number.isInteger(height)||
      x<0||y<0||width<=0||height<=0||x+width>image.width||y+height>image.height){
      throw new RangeError('Invalid data texture region');
    }
    this.needsUpdate=true;
    this.updateRect={x,y,width,height,version:this.version};
    return this;
  }
}
export class CanvasTexture extends Texture {constructor(...args){super(...args);this.isCanvasTexture=true;this.needsUpdate=true;}}
export class DepthTexture extends Texture {constructor(width,height,type=K.UnsignedIntType){super({width,height});this.isDepthTexture=true;this.type=type;this.format=K.DepthFormat;this.flipY=false;this.generateMipmaps=false;this.minFilter=this.magFilter=K.NearestFilter;}}
export class TextureLoader {
  load(url,done,onProgress,error){const image=new Image(),texture=new Texture(image);image.crossOrigin='anonymous';image.onload=()=>{texture.needsUpdate=true;done?.(texture);};image.onerror=error;image.src=url;return texture;}
  loadAsync(url){return new Promise((ok,fail)=>this.load(url,ok,undefined,fail));}
}
export class WebGLRenderTarget extends EventDispatcher {
  constructor(width=1,height=1,opts={}){
    super();this.isWebGLRenderTarget=true;this.isRenderTarget=true;this.width=width;this.height=height;
    this.samples=opts.samples??0;this.depthBuffer=opts.depthBuffer??true;this.stencilBuffer=opts.stencilBuffer??false;
    this.depthTexture=opts.depthTexture??null;
    this.reuseOpaque=opts.reuseOpaque===true;
    this.discardSamples=opts.discardSamples===true;
    this.texture=new Texture({width,height});this.texture.isRenderTargetTexture=true;
    this.texture.flipY=false;this.texture.generateMipmaps=false;this.texture.minFilter=K.LinearFilter;
    for(const key of ['type','format','colorSpace','minFilter','magFilter','generateMipmaps'])if(opts[key]!==undefined)this.texture[key]=opts[key];
  }
  setSize(w,h){if(w===this.width&&h===this.height)return;this.dispose();this.width=w;this.height=h;this.texture.image={width:w,height:h};if(this.depthTexture)this.depthTexture.image={width:w,height:h};}
  clone(){return new WebGLRenderTarget(this.width,this.height,{...this.texture,depthBuffer:this.depthBuffer,stencilBuffer:this.stencilBuffer,samples:this.samples,reuseOpaque:this.reuseOpaque,discardSamples:this.discardSamples});}
  dispose(){this.dispatchEvent({type:'dispose'});}
}
