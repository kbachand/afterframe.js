import {registerInstanceBatch,prepareInstanceRun} from './instance_batch.js';
import {registerTransformBatch,prepareTransformRun,opaqueGroupKey} from './transform_batch.js';
import {linkDrawFiber} from './fiber.js';
import { createDrawStream } from '../draw-stream.mjs';
import { inspectCapabilities, fitDrawingBuffer } from '../capabilities.mjs';
import { createPrograms } from './program_store.js';
import { createTextureStore } from './texture_store.js';
import { createVertexStore } from './vertex_store.js';
import { collectLighting,clipPlanes,culled,drawShadow } from './lighting.js';
import { Matrix3,Vector2,Vector3,Color } from './math.js';
import { Mesh,OrthographicCamera } from './graph.js';
import { PlaneGeometry } from './geometry.js';
import { ShaderMaterial,MeshDepthMaterial,WebGLRenderTarget,UniformsUtils } from './appearance.js';
import { ShaderLib } from './shaders.js';
import { SRGBColorSpace,HalfFloatType } from './constants.js';

const identity=new Matrix3(),origin=new Vector3();
const renderStats=()=>({frame:0,calls:0,triangles:0,points:0,lines:0,prepassCalls:0,prepassTriangles:0});
function info(){
  return {programs:[],autoReset:true,memory:{textures:0,geometries:0},render:renderStats(),
    reset(){const r=this.render;r.calls=r.triangles=r.points=r.lines=r.prepassCalls=r.prepassTriangles=0;}};
}
function matrix(texture){if(!texture)return identity;if(texture.matrixAutoUpdate)texture.updateMatrix();return texture.matrix;}
function orderOpaque(a,b){return a.o.renderOrder-b.o.renderOrder||a.m.id-b.m.id||a.cluster-b.cluster||a.z-b.z||a.o.id-b.o.id;}
function orderAlpha(a,b){return a.o.renderOrder-b.o.renderOrder||b.z-a.z||a.o.id-b.o.id;}
function frameList(scene,camera,shadow=false,batches=null){
  const opaque=[],glass=[],alpha=[];
  let planes;
  scene.traverseVisible(o=>{
    if(!o.geometry||!o.material||!o.layers.test(camera.layers)||(shadow&&!o.castShadow))return;
    if(o.frustumCulled&&culled(o,planes??=clipPlanes(camera)))return;
    const z=-origin.setFromMatrixPosition(o.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z;
    const push=(m,group)=>{
      if(!m?.visible)return;
      const target=shadow?opaque:m.transmission>0?glass:m.transparent?alpha:opaque;
      const cluster=batches?.size&&target===opaque&&!group?opaqueGroupKey(batches,o,m):0;
      target.push({o,m,group,z,cluster});
    };
    if(Array.isArray(o.material))for(const g of o.geometry.groups)push(o.material[g.materialIndex],g);
    else push(o.material,null);
  });
  if(opaque.length>1)opaque.sort(orderOpaque);
  if(alpha.length>1)alpha.sort(orderAlpha);
  return {opaque,alpha,glass};
}
function depthOf(o,m,cache){
  if(o.customDepthMaterial)return o.customDepthMaterial;
  if(m.isMeshDepthMaterial||m.isMeshDistanceMaterial)return m;
  let d=cache.get(m);
  if(!d){d=new MeshDepthMaterial();cache.set(m,d);}
  d.map=m.alphaTest?m.map:null;d.alphaMap=m.alphaMap;d.alphaTest=m.alphaTest;d.side=m.shadowSide??m.side;
  return d;
}
export class AfterframeRenderer {
  constructor({canvas,context,alpha=false,limitPixels=false,...attributes}={}){
    this.domElement=canvas??context?.canvas??document.createElement('canvas');
    this.gl=context??this.domElement.getContext('webgl2',{alpha,...attributes});
    if(!this.gl)throw Error('WebGL 2 unavailable');
    this.alpha=alpha;this.limitPixels=limitPixels;this.ratio=1;this.width=this.domElement.width;this.height=this.domElement.height;
    this.info=info();this.debug={};this.shadowMap={enabled:false,autoUpdate:true,needsUpdate:false};
    this.outputColorSpace=SRGBColorSpace;this.toneMapping=0;this.toneMappingExposure=1;
    this.depthMaterials=new WeakMap();this.activeTarget=null;
    this.onLoss=e=>{e.preventDefault();this.lost=true;this.release();};
    this.onRestore=()=>{this.initialize();this.shadowMap.needsUpdate=true;this.lost=false;};
    this.domElement.addEventListener('webglcontextlost',this.onLoss);
    this.domElement.addEventListener('webglcontextrestored',this.onRestore);
    this.initialize();
  }
  initialize(){
    const gl=this.gl,limits=this.profile=inspectCapabilities(gl);
    this.extensions={has:name=>Boolean(gl.getExtension(name)),get:name=>gl.getExtension(name)};
    this.capabilities={maxSamples:limits.maxSamples,maxTextureSize:limits.maxWidth,getMaxAnisotropy:()=>this.textures.maxAnisotropy};
    this.maxShadow=Math.min(limits.maxWidth,limits.maxHeight,limits.compact?1536:4096);
    this.info.programs=[];this.info.memory={textures:0,geometries:0};
    this.textures=createTextureStore(gl,this.info,limits);this.vertices=createVertexStore(gl,this.info);
    this.programs=createPrograms(this,this.textures);
    this.stream=createDrawStream(gl,{onSubmit:(n,mode,copies)=>{
      const stats=this.info.render;stats.calls++;
      if(mode===gl.TRIANGLES)stats.triangles+=n*copies/3;
      else if(mode===gl.POINTS)stats.points+=n*copies;
      else stats.lines+=n*copies/(mode===gl.LINES?2:1);
    }});
    gl.depthFunc(gl.LEQUAL);this.activeTarget=null;this.state={};
  }
  instanceBatches=new Map();
  batchInstances(meshes,options){return this.disposed?null:registerInstanceBatch(this.instanceBatches,meshes,options);}
  batches=new Map();
  batchMeshes(meshes,options){return this.disposed?null:registerTransformBatch(this.batches,meshes,options);}
  getContext(){return this.gl;}
  getDrawingBufferSize(out){return out.set(this.gl.drawingBufferWidth,this.gl.drawingBufferHeight);}
  getSize(out){return out.set(this.width,this.height);}
  getPixelRatio(){return this.ratio;}
  setPixelRatio(r){if(r>0&&r!==this.ratio){this.ratio=r;this.setSize(this.width,this.height,false);}}
  setSize(w,h,style=true){
    this.width=w;this.height=h;
    const c=this.domElement,scale=Math.min(this.ratio,this.profile.maxWidth/w,this.profile.maxHeight/h);
    const {width:x,height:y}=this.limitPixels&&w>0&&h>0?fitDrawingBuffer(this.profile,w,h,scale):
      {width:Math.max(1,Math.floor(w*scale)),height:Math.max(1,Math.floor(h*scale))};
    if(c.width!==x)c.width=x;if(c.height!==y)c.height=y;
    if(style){c.style.width=w+'px';c.style.height=h+'px';}
    if(!this.activeTarget)this.gl.viewport(0,0,x,y);
  }
  initTexture(t){this.textures.bind(t,0);}
  getRenderTarget(){return this.activeTarget;}
  getActiveCubeFace(){return 0;}
  getActiveMipmapLevel(){return 0;}
  setRenderTarget(t){this.textures.target(t??null);this.activeTarget=t??null;}
  // Use the same material and variant as the actual shadow pass. Callers
  // can warm individual casters without changing the scene or framebuffer.
  prepareShadow(object,material){
    return this.programs.prepare(depthOf(object,material,this.depthMaterials),object,{key:0},true).program;
  }
  compile(root,camera,scene=root){
    const frame=collectLighting(scene,camera,this),materials=new Set();
    root.traverse(o=>{
      if(!o.geometry||!o.material)return;
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        if(!m)continue;
        const depth=m.isMeshDepthMaterial||m.isMeshDistanceMaterial;
        this.programs.prepare(m,o,frame,depth);
        if(o.castShadow&&frame.shadow)this.prepareShadow(o,m);
        materials.add(m);
      }
    });
    // A prewarm root can contain detached copies of the registered meshes.
    if(this.batches.size){
      const seen=new Set();
      for(const {batch} of this.batches.values()){
        if(!seen.has(batch)&&materials.has(batch.material)){
          seen.add(batch);this.programs.prepare(batch.material,batch.mesh,frame);
        }
      }
    }
    if(this.instanceBatches.size){
      const seen=new Set(this.instanceBatches.values());
      for(const batch of seen)if(materials.has(batch.material))this.programs.prepare(batch.material,batch.mesh,frame);
    }
    return materials;
  }
  async compileAsync(root,camera,scene=root){
    const result=this.compile(root,camera,scene),list=this.info.programs;
    while(!this.lost&&!this.disposed&&list===this.info.programs&&list.some(p=>!p.isReady()))
      await new Promise(resolve=>setTimeout(resolve,4));
    if(!this.lost&&!this.disposed)for(const p of list)p.getUniforms();
    return result;
  }
  submit(item,scene,camera,frame,depth=false){
    const {o,group}=item;
    const m=depth?depthOf(o,item.m,this.depthMaterials):item.m;
    if(!depth)o.onBeforeRender?.(this,scene,camera,o.geometry,m,group);
    const variant=this.programs.prepare(m,o,frame,depth),program=variant.program;
    const inputs=program.getUniforms();
    const wire=m.wireframe&&o.isMesh;
    const draw=this.vertices.bind(o,program.program,wire);if(!draw)return;
    const {indexType,stride,count,mode,instances}=draw;
    const range=o.geometry.drawRange??{start:0,count:Infinity},step=wire?2:1;
    const start=Math.max(range.start,group?.start??0)*step;
    const end=Math.min(count,(range.start+range.count)*step,group?(group.start+group.count)*step:Infinity);
    if(end<=start||instances===0)return;
    const u=frame.u;
    if(o.transformBatch){
      const batch=o.transformBatch;
      u.afViews=batch.views;u.afWorlds=batch.worlds;u.afNormals=batch.normals;
    }else{
      o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,o.matrixWorld);
      o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
    }
    u.modelViewMatrix=o.modelViewMatrix;u.modelMatrix=o.matrixWorld;u.normalMatrix=o.normalMatrix;
    u.afReceive=o.receiveShadow;u.diffuse=m.color;u.emissive=this.emissive.copy(m.emissive).multiplyScalar(m.emissiveIntensity);
    u.afMapMatrix=matrix(m.map??m.roughnessMap);u.afBumpMatrix=matrix(m.bumpMap);u.afPointScale=m.sizeAttenuation?this.height*this.ratio*.5:1;
    variant.submit ??= linkDrawFiber(this,program,inputs,variant.custom,m,u,depth,variant.opaque);
    variant.submit(frame,o,mode,start*stride,end-start,indexType,instances);
    if(!depth)o.onAfterRender?.(this,scene,camera,o.geometry,m,group);
  }
  emissive=new Color();
  clearTint=new Color();
  // Clears respect the write masks. Reset them only if a previous draw
  // disabled them, including transparent passes and depth-only targets.
  enableWrites(){
    const gl=this.gl,state=this.state;
    if(state.write!==true){gl.depthMask(true);state.write=true;}
    if(state.color!==true){gl.colorMask(true,true,true,true);state.color=true;}
  }
  clear(scene,frame){
    const gl=this.gl,b=scene.background;
    this.enableWrites();
    const c=b?.isColor?(frame.output?this.clearTint.copy(b).convertLinearToSRGB():b):null;
    const red=c?.r??0,green=c?.g??0,blue=c?.b??0,alpha=c||!this.alpha?1:0,state=this.state;
    if(state.red!==red||state.green!==green||state.blue!==blue||state.alpha!==alpha){
      gl.clearColor(red,green,blue,alpha);
      state.red=red;state.green=green;state.blue=blue;state.alpha=alpha;
    }
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    if(b?.isTexture){
      if(!this.background){
        const material=new ShaderMaterial({...ShaderLib.background,uniforms:UniformsUtils.clone(ShaderLib.background.uniforms),depthTest:false,depthWrite:false,toneMapped:false});
        this.background={o:new Mesh(new PlaneGeometry(2,2),material),m:material,camera:new OrthographicCamera()};
      }
      this.background.m.uniforms.t2D.value=b;
      this.submit(this.background,scene,this.background.camera,frame);
    }
  }
  render(scene,camera){
    if(this.lost||this.disposed||this.gl.isContextLost())return;
    if(this.info.autoReset)this.info.reset();this.info.render.frame++;
    if(scene.matrixWorldAutoUpdate!==false)scene.updateMatrixWorld();
    if(!camera.parent)camera.updateMatrixWorld();
    const frame=collectLighting(scene,camera,this);
    if(frame.shadow)drawShadow(this,frame,shadowCamera=>{
      const shadowFrame={key:0,local:[],directional:[],token:{},u:{viewMatrix:shadowCamera.matrixWorldInverse,
        projectionMatrix:shadowCamera.projectionMatrix,cameraPosition:shadowCamera.position}};
      for(const item of frameList(scene,shadowCamera,true).opaque)this.submit(item,scene,shadowCamera,shadowFrame,true);
    });
    const {opaque,glass,alpha}=frameList(scene,camera,false,this.batches);
    const drawList=(list,f,transforms)=>{
      for(let i=0;i<list.length;){
        let item=list[i],count=0;
        if(this.instanceBatches.size&&item.o.isInstancedMesh){
          count=prepareInstanceRun(this.instanceBatches,list,i,camera);
          if(count)item=this.instanceBatches.get(item.o).item;
        }else if(transforms&&this.batches.size){
          count=prepareTransformRun(this.batches,list,i,camera);
          if(count)item=this.batches.get(item.o).batch.item;
        }
        this.submit(item,scene,camera,f);
        i+=count||1;
      }
    };
    const drawOpaque=f=>{
      this.clear(scene,f);
      drawList(opaque,f,true);
    };
    if(glass.length){
      const target=this.activeTarget;
      const w=target?.width??this.gl.drawingBufferWidth,h=target?.height??this.gl.drawingBufferHeight;
      const scale=Math.min(1,(this.profile.compact?768:1536)/Math.max(w,h));
      this.capture??=new WebGLRenderTarget(1,1,{type:HalfFloatType});
      this.capture.setSize(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)));
      try{
        this.setRenderTarget(this.capture);const linear=collectLighting(scene,camera,this);
        for(const k of ['directionalShadowMap','afShadowClip','afShadowSettings'])linear.u[k]=frame.u[k];
        drawOpaque(linear);
      }finally{this.setRenderTarget(target);}
      frame.u.afOpaque=this.capture.texture;frame.u.afViewport=new Vector2(w,h);
    }
    drawOpaque(frame);
    for(const item of glass)this.submit(item,scene,camera,frame);
    drawList(alpha,frame,false);
    this.enableWrites();
  }
  resetState(){
    const gl=this.gl;
    this.state={};this.textures.invalidateBindings();this.vertices.invalidateBindings();
    gl.bindVertexArray(null);gl.useProgram(null);gl.depthFunc(gl.LEQUAL);this.setRenderTarget(null);
  }
  forceContextLoss(){this.gl.getExtension('WEBGL_lose_context')?.loseContext();}
  release(){this.programs.dispose();this.vertices.dispose();this.textures.dispose();}
  dispose(){
    if(this.disposed)return;this.disposed=true;
    this.domElement.removeEventListener('webglcontextlost',this.onLoss);
    this.domElement.removeEventListener('webglcontextrestored',this.onRestore);
    for(const batch of this.instanceBatches.values())batch.dispose();
    for(const entry of this.batches.values())entry.batch.dispose();
    this.capture?.dispose();this.background?.o.geometry.dispose();this.background?.m.dispose();if(!this.lost)this.release();
  }
}
