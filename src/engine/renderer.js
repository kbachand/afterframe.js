import {registerInstanceBatch,prepareInstanceRun} from './instance_batch.js';
import {transmissionBounds,neededForTransmission} from './transmission_bounds.js';
import {registerTransformBatch,prepareTransformRun,opaqueGroupKey,TRANSFORM_SLOTS,WIDE_TRANSFORM_SLOTS} from './transform_batch.js';
import {waitForSubmission} from './carbon_fiber.js';
import {linkDrawFiber} from './fiber.js';
import { createDrawStream } from '../draw-stream.mjs';
import { inspectCapabilities, fitDrawingBuffer } from '../capabilities.mjs';
import { createPrograms } from './program_store.js';
import { createTextureStore } from './texture_store.js';
import { createVertexStore } from './vertex_store.js';
import { collectLighting,captureLighting,clipPlanes,culled,drawShadow } from './lighting.js';
import { Matrix3,Matrix4,Vector2,Color } from './math.js';
import { Mesh,InstancedMesh,OrthographicCamera } from './graph.js';
import { PlaneGeometry } from './geometry.js';
import { BufferGeometry } from './geometry_buffers.js';
import { ShaderMaterial,MeshDepthMaterial,WebGLRenderTarget,UniformsUtils } from './appearance.js';
import { ShaderLib } from './shaders.js';
import { SRGBColorSpace,HalfFloatType } from './constants.js';

const identity=new Matrix3();
const renderStats=()=>({frame:0,calls:0,triangles:0,points:0,lines:0,prepassCalls:0,prepassTriangles:0});
function info(){
  return {programs:[],autoReset:true,memory:{textures:0,geometries:0},render:renderStats(),
    reset(){const r=this.render;r.calls=r.triangles=r.points=r.lines=r.prepassCalls=r.prepassTriangles=0;}};
}
function matrix(texture){if(!texture)return identity;if(texture.matrixAutoUpdate)texture.updateMatrix();return texture.matrix;}
// A glass hook can switch targets and resolve partially drawn glass over
// the MSAA color snapshot. Keep a separate render for these custom passes.
const defaultBefore=Mesh.prototype.onBeforeRender,defaultAfter=Mesh.prototype.onAfterRender;
function hasRenderHook({o}){
  return o.onBeforeRender!==defaultBefore || o.onAfterRender!==defaultAfter;
}
function meshRun(list){
  return list.length>1?{geometry:null,material:null,version:0,slots:0,receive:false,wire:false,variant:null,draw:null,
    other:null,otherVersion:0,otherVariant:null}:null;
}
function orderOpaque(a,b){return a.priority-b.priority||a.m.id-b.m.id||a.cluster-b.cluster||a.z-b.z||a.o.id-b.o.id;}
function orderAlpha(a,b){return a.priority-b.priority||b.z-a.z||a.o.id-b.o.id;}
const MAX_POOLED_ITEMS=4096;
function rememberOrder(items,order){
  order.length=items.length;
  for(let i=0;i<items.length;i++)order[i]=items[i].slot;
  return items;
}
// Reuse render records across frames without retaining meshes or materials.
// Nested renders borrow their own lists until the outer pass has finished.
class RenderList {
  opaque=[];glass=[];alpha=[];items=[];count=0;
  opaqueOrder=[];alphaOrder=[];shadowOrder=[];spare=[];
  push(o,m,group,z,shadow,batches){
    if(!m?.visible)return;
    const target=shadow?this.opaque:m.transmission>0?this.glass:m.transparent?this.alpha:this.opaque;
    const item=this.items[this.count++]??={o:null,m:null,group:null,z:0,cluster:0,slot:0,priority:0,captured:null};
    item.o=o;item.m=m;item.group=group;item.z=z;item.slot=target.length;
    item.cluster=batches?.size&&target===this.opaque&&!group?opaqueGroupKey(batches,o,m):0;
    target.push(item);
  }
  // Retain only a permutation of traversal slots. Every comparison reads
  // this pass's objects, depths and batch keys. Repair a few crossings with
  // insertion sort, falling back to the original list after O(n) shifts.
  ordered(items,order,compare){
    const n=items.length;
    let reusable=n<=MAX_POOLED_ITEMS;
    // Sample the primary key once after traversal, including for a full sort.
    // Nonfinite keys can make the comparator nontransitive. Always use the
    // browser's stable sort from traversal order in that case.
    for(let i=0;i<n;i++){
      const item=items[i];
      item.priority=item.o.renderOrder;
      if(!Number.isFinite(item.z)||!Number.isFinite(item.priority)||
         !Number.isFinite(item.o.id)||!Number.isFinite(item.m.id))reusable=false;
    }
    if(!reusable)return items.sort(compare);
    if(order.length!==n)return rememberOrder(items.sort(compare),order);
    const sorted=this.spare;
    sorted.length=n;
    let shifts=0;
    for(let i=0;i<n;i++){
      const item=items[order[i]];
      let j=i;
      while(j){
        const previous=sorted[j-1],difference=compare(previous,item);
        // Ties, including groups of one mesh, follow this pass's traversal.
        if(difference<0||(!difference&&previous.slot<item.slot))break;
        // One shift per item examined, plus a small allowance for an early
        // cluster of crossings. Abandon shuffled lists near the start.
        if(++shifts>i+16)return rememberOrder(items.sort(compare),order);
        sorted[j]=previous;
        j--;
      }
      sorted[j]=item;
    }
    this.spare=items;
    return shifts?rememberOrder(sorted,order):sorted;
  }
  clear(){
    for(let i=0;i<this.count;i++){
      const item=this.items[i];
      item.o=item.m=item.group=item.captured=null;
      item.priority=0;
    }
    this.opaque.length=this.glass.length=this.alpha.length=this.spare.length=this.count=0;
    // Avoid keeping a large pool after a one-off scene.
    if(this.items.length>MAX_POOLED_ITEMS)this.items.length=MAX_POOLED_ITEMS;
  }
}
function frameList(list,scene,camera,shadow=false,batches=null,renderer=null,scratch=null){
  let planes;
  function visit(o){
    if(!o.geometry||!o.material||!o.layers.test(camera.layers)||(shadow&&!o.castShadow))return;
    if(o.frustumCulled&&culled(o,planes??=clipPlanes(camera,list)))return;
    // Only the projected depth participates in the stable draw order.
    const e=camera.matrixWorldInverse.elements,v=o.matrixWorld.elements,x=v[12],y=v[13],z=v[14];
    const w=1/(x*e[3]+y*e[7]+z*e[11]+e[15]);
    const depth=-(x*e[2]+y*e[6]+z*e[10]+e[14])*w;
    if(Array.isArray(o.material))for(const g of o.geometry.groups)list.push(o,o.material[g.materialIndex],g,depth,shadow,batches);
    else list.push(o,o.material,null,depth,shadow,batches);
  }
  let frame;
  if(renderer)frame=collectLighting(scene,camera,renderer,visit,scratch);
  else scene.traverseVisible(visit);
  if(list.opaque.length>1)list.opaque=list.ordered(list.opaque,shadow?list.shadowOrder:list.opaqueOrder,orderOpaque);
  if(list.alpha.length>1)list.alpha=list.ordered(list.alpha,list.alphaOrder,orderAlpha);
  return frame;
}
function depthOf(o,m,cache){
  if(o.customDepthMaterial)return o.customDepthMaterial;
  if(m.isMeshDepthMaterial||m.isMeshDistanceMaterial)return m;
  let d=cache.get(m);
  if(!d){d=new MeshDepthMaterial();cache.set(m,d);}
  d.map=m.alphaTest?m.map:null;d.alphaMap=m.alphaMap;d.alphaTest=m.alphaTest;d.side=m.shadowSide??m.side;
  return d;
}
// Round the camera inputs as uniformMatrix4fv would, then form the product
// once per pass. Linked programs retain the last uploaded matrix independently.
const projection = {elements:new Float32Array(16)}, view = {elements:new Float32Array(16)};
function clipFromWorld(camera, scratch) {
  projection.elements.set(camera.projectionMatrix.elements);
  view.elements.set(camera.matrixWorldInverse.elements);
  // The product belongs to this pass. A nested draw can reuse the same
  // camera with a different pose before the outer draw resumes.
  const matrix = scratch ? (scratch.clip ??= new Matrix4()) : new Matrix4();
  return matrix.multiplyMatrices(projection, view);
}
export class AfterframeRenderer {
  constructor({canvas,context,alpha=false,limitPixels=false,reuseCaptureTransforms=false,reuseCaptureLighting=false,...attributes}={}){
    this.domElement=canvas??context?.canvas??document.createElement('canvas');
    this.gl=context??this.domElement.getContext('webgl2',{alpha,...attributes});
    if(!this.gl)throw Error('WebGL 2 unavailable');
    this.alpha=alpha;this.limitPixels=limitPixels;this.ratio=1;this.width=this.domElement.width;this.height=this.domElement.height;
    this.reuseCaptureTransforms=reuseCaptureTransforms===true;
    this.reuseCaptureLighting=reuseCaptureLighting===true;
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
    this.staticBatchLimit=undefined;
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
  get maxStaticBatchSize(){
    // Reserve at least 112 vectors for non-batch vertex uniforms.
    return this.staticBatchLimit??=(this.gl?.getParameter?.(this.gl.MAX_VERTEX_UNIFORM_VECTORS)>=640
      ?WIDE_TRANSFORM_SLOTS:TRANSFORM_SLOTS);
  }
  batchMeshes(meshes,options){
    if(this.disposed)return null;
    const limit=options?.staticIndices===true&&meshes?.length>TRANSFORM_SLOTS?this.maxStaticBatchSize:TRANSFORM_SLOTS;
    return registerTransformBatch(this.batches,meshes,options,limit);
  }
  getContext(){return this.gl;}
  getDrawingBufferSize(out){return out.set(this.gl.drawingBufferWidth,this.gl.drawingBufferHeight);}
  getSize(out){return out.set(this.width,this.height);}
  getPixelRatio(){return this.ratio;}
  setPixelRatio(r){if(r>0&&r!==this.ratio){this.ratio=r;this.setSize(this.width,this.height,false);}}
  // Commit CSS-space dimensions and scale in a single sizing pass. This
  // leaves CSS layout alone and avoids allocating a scaled old viewport.
  setDrawingBufferSize(width,height,ratio){
    if(![width,height,ratio,width*height].every(v=>Number.isFinite(v)&&v>0))
      throw new RangeError('Expected positive drawing dimensions and pixel ratio');
    this.ratio=ratio;
    this.setSize(width,height,false);
  }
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
    // The staging mesh inherits the first visible member's shadow state
    // when submitted. Warm only states that exist without mutating the mesh.
    const prepareBatch = (batch,instanced) => {
      const {material,mesh,entries}=batch;
      if(!frame.shadow||material.specializeShadows!==true){
        this.programs.prepare(material,mesh,frame);
        return;
      }
      let seen=0;
      for(const entry of entries){
        const member=instanced?entry:entry.object;
        const receive=!!member.receiveShadow,bit=receive?2:1;
        if(seen&bit)continue;
        this.programs.prepare(material,mesh,frame,false,receive);
        seen|=bit;
        if(seen===3)break;
      }
    };
    // A prewarm root can contain detached copies of the registered meshes.
    if(this.batches.size){
      const seen=new Set();
      for(const {batch} of this.batches.values()){
        if(!seen.has(batch)&&materials.has(batch.material)){
          seen.add(batch);prepareBatch(batch,false);
        }
      }
    }
    if(this.instanceBatches.size){
      const seen=new Set(this.instanceBatches.values());
      for(const batch of seen)if(materials.has(batch.material))prepareBatch(batch,true);
    }
    return materials;
  }
  // Call after program preparation. Each step warms at most one geometry
  // and program pair without clearing or drawing. Only the normal vertex
  // store owns the GPU handles, even if the caller stops halfway through.
  *prepareVertexSteps(root,camera,scene=root){
    const store=this.vertices;
    const valid=()=>!this.disposed&&!this.lost&&this.vertices===store&&!this.gl.isContextLost();
    if(!valid())return 0;
    if(scene.matrixWorldAutoUpdate!==false)scene.updateMatrixWorld();
    if(!camera.parent)camera.updateMatrixWorld();
    const frame=collectLighting(scene,camera,this), items=[];
    let planes;
    root.traverseVisible(o=>{
      if(!o.geometry||!o.material)return;
      // A custom render hook can replace the geometry or attribute layout.
      if(o.onBeforeRender&&o.onBeforeRender!==Mesh.prototype.onBeforeRender)return;
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        if(!m?.visible)continue;
        if(o.castShadow&&frame.shadow)items.push({o,m,shadow:true});
        if(o.layers.test(camera.layers)&&!this.instanceBatches.has(o)&&!this.batches.has(o))
          items.push({o,m,shadow:false});
      }
    });
    let count=0;
    for(const {o,m,shadow} of items){
      if(!valid())break;
      if(o.frustumCulled){
        const owner=o.isInstancedMesh?o:o.geometry;
        const standard=o.isInstancedMesh?InstancedMesh.prototype:BufferGeometry.prototype;
        if(!owner.boundingSphere&&owner.computeBoundingSphere===standard.computeBoundingSphere&&
           o.geometry.computeBoundingSphere===BufferGeometry.prototype.computeBoundingSphere){
          for(const _ of owner.computeBoundingSphereSteps()){
            yield;
            if(!valid())return count;
          }
        }
        // The light uses a different frustum during its shadow pass.
        if(!shadow&&owner.boundingSphere&&culled(o,planes??=clipPlanes(camera)))continue;
      }
      const material=shadow?depthOf(o,m,this.depthMaterials):m;
      const {program}=this.programs.prepare(material,o,shadow?{key:0}:frame,shadow);
      if(!program.isReady())continue;
      program.getUniforms();
      if(store.bind(o,program.program,material.wireframe&&o.isMesh))count++;
      yield;
    }
    return count;
  }
  async compileAsync(root,camera,scene=root){
    const result=this.compile(root,camera,scene),list=this.info.programs;
    while(!this.lost&&!this.disposed&&list===this.info.programs&&list.some(p=>!p.isReady()))
      await new Promise(resolve=>setTimeout(resolve,4));
    if(!this.lost&&!this.disposed)for(const p of list)p.getUniforms();
    return result;
  }
  submit(item,scene,camera,frame,depth=false,run=null){
    const {o,group}=item;
    const m=depth?depthOf(o,item.m,this.depthMaterials):item.m;
    // Consecutive ordinary meshes can share a linked variant and a bound
    // vertex layout. Each list owns the run. Hooks, even those that render
    // a nested scene or change attributes, always end it before they run.
    const hooks=!depth&&hasRenderHook(item);
    // Split static ranges share a shader when their palette sizes agree.
    // Dynamic batches can rewrite their index storage between runs.
    const slots=o.transformBatch?.capacity??0;
    const reusable=run&&!hooks&&!group&&o.isMesh&&!o.isInstancedMesh&&
      (!o.transformBatch||o.transformBatch.spans)&&!o.afTransformSlot&&!o.instanceMatrix&&!o.instanceColor&&!o.isPoints&&!o.isLine;
    let variant,draw;
    if(reusable&&run.geometry&&run.slots===slots&&run.material===m&&run.version===m.version&&
       run.receive===o.receiveShadow&&run.wire===m.wireframe&&
       (run.geometry===o.geometry||!!run.geometry.attributes.color===!!o.geometry.attributes.color)){
      variant=run.variant;
      if(!slots&&run.geometry===o.geometry)draw=run.draw;
    }
    if(!draw&&reusable&&!slots&&!run.slots&&run.geometry===o.geometry&&run.other===m&&
       run.otherVersion===m.version&&run.receive===o.receiveShadow&&run.wire===m.wireframe){
      variant=run.otherVariant;draw=run.draw;
    }
    if(!draw){
      // A transparent run can alternate materials while keeping one VAO.
      // Reuse only an already-linked program on the exact same layout.
      // A first compile or a draw hook can replace attributes.
      const previous=reusable&&!slots&&!run.slots&&run.geometry===o.geometry&&
        run.receive===o.receiveShadow&&run.wire===m.wireframe?run.variant.program:null;
      if(run)run.geometry=null;
      if(hooks)o.onBeforeRender?.(this,scene,camera,o.geometry,m,group);
      const uploads=this.vertices.uploads;
      // Color is the only geometry attribute involved in the program key
      // for ordinary meshes. Distinct geometries still bind their own VAOs.
      variant??=this.programs.prepare(m,o,frame,depth);
      variant.inputs??=variant.program.getUniforms();
      const shared=previous&&variant.program===previous&&variant.submit;
      draw=shared?run.draw:this.vertices.bind(o,variant.program.program,m.wireframe&&o.isMesh);
      if(!draw)return;
      // First-time compile and upload callbacks can edit the material or
      // replace attributes during binding. Revalidate on the next sibling.
      if(reusable&&variant.submit&&this.vertices.uploads===uploads){
        run.other=shared?run.material:null;
        run.otherVariant=shared?run.variant:null;
        run.otherVersion=run.version;
        run.geometry=o.geometry;run.slots=slots;run.material=m;run.version=m.version;
        run.receive=o.receiveShadow;run.wire=m.wireframe;
        run.variant=variant;run.draw=draw;
      }
    }
    const wire=m.wireframe&&o.isMesh;
    const {indexType,stride,count,mode,instances}=draw;
    const range=o.geometry.drawRange??{start:0,count:Infinity},step=wire?2:1;
    const start=Math.max(range.start,group?.start??0)*step;
    const end=Math.min(count,(range.start+range.count)*step,group?(group.start+group.count)*step:Infinity);
    if(end<=start||instances===0)return;
    const u=frame.u;
    if(variant.composed && !u.afClipFromWorld)u.afClipFromWorld=clipFromWorld(camera,frame.scratch);
    if(o.transformBatch){
      const batch=o.transformBatch;
      u.afViews=batch.views;u.afWorlds=batch.worlds;u.afNormals=batch.normals;
    }else if(!item.captured||item.captured!==frame.replay||item.captured.frame!==this.info.render.frame){
      // Only a draw that survived the capture bounds owns these matrices.
      // A nested render can overwrite them, even when the camera is stable.
      o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,o.matrixWorld);
      o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
      if(frame.capture&&!o.isInstancedMesh&&!group)item.captured=frame.capture;
    }
    u.modelViewMatrix=o.modelViewMatrix;u.modelMatrix=o.matrixWorld;u.normalMatrix=o.normalMatrix;
    u.afReceive=o.receiveShadow;u.diffuse=m.color;u.emissive=this.emissive.copy(m.emissive).multiplyScalar(m.emissiveIntensity);
    u.afMapMatrix=matrix(m.map??m.roughnessMap);u.afBumpMatrix=matrix(m.bumpMap);u.afPointScale=m.sizeAttenuation?this.height*this.ratio*.5:1;
    variant.submit ??= linkDrawFiber(this,variant.program,variant.inputs,variant.custom,m,u,depth,variant.opaque);
    const spans=o.transformBatch?.spans;
    variant.submit(frame,o,mode,start*stride,end-start,indexType,instances,!group&&spans?.length>1?spans:null);
    if(!depth&&o.onAfterRender!==defaultAfter){
      if(run)run.geometry=null;
      o.onAfterRender?.(this,scene,camera,o.geometry,m,group);
    }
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
    const scratch=this.renderScratch??{list:new RenderList(),lights:{}};
    this.renderScratch=null;
    try{this.renderPass(scene,camera,scratch);}
    finally{
      scratch.list.clear();
      this.renderScratch=scratch;
    }
  }
  waitForSubmission(signal,deadline=performance.now()+140){return waitForSubmission(this.gl,signal,deadline);}
  async preparePipelines(scene,camera,{signal,budgetMs=140}={}){
    if(!Number.isFinite(budgetMs)||budgetMs<0)throw new RangeError('Expected a finite, nonnegative preparation budget');
    const steps=this.preparePipelineSteps(scene,camera,signal,performance.now()+budgetMs);
    try{
      let step=steps.next();
      while(!step.done)step=steps.next(await step.value);
    }finally{steps.return();}
  }
  // Only for an unpresented canvas, after linking. Some drivers specialize
  // shaders for the actual vertex layout and framebuffer on the first draw.
  // Exercise one triangle per program through the normal draw fiber, with
  // independent GPU checkpoints so another visible surface can keep drawing.
  *preparePipelineSteps(scene,camera,signal,deadline=performance.now()+140,{root=scene,target=null}={}){
    const gl=this.gl,programs=this.programs;
    const valid=()=>performance.now()<deadline&&!this.disposed&&!this.lost&&!signal?.aborted&&
      programs===this.programs&&this.activeTarget===target&&!this.info.render.frame&&!gl.isContextLost();
    // A single linked pipeline has no competing batches to separate.
    // Leave its only submission to the real frame, avoiding an extra fence.
    if((root!==scene||target)&&this.shadowMap.enabled)return;
    if(root===scene&&!this.shadowMap.enabled&&this.info.programs.length===1)return;
    if(!Number.isFinite(deadline)||!valid()||!gl.fenceSync||!gl.clientWaitSync||!gl.deleteSync)return;
    if(scene.matrixWorldAutoUpdate!==false)scene.updateMatrixWorld();
    if(!camera.parent)camera.updateMatrixWorld();
    if(root!==scene&&root.matrixWorldAutoUpdate!==false)root.updateMatrixWorld();
    const list=new RenderList(),frame=collectLighting(scene,camera,this),seen=new Set();
    try{
      if(frame.shadow){
        this.renderShadow(scene,frame,list);
        if(!(yield waitForSubmission(gl,signal,deadline))||!valid())return;
      }
      frameList(list,root,camera,false,this.batches);
      for(const items of [list.opaque,list.alpha])for(let i=0;i<items.length;){
        // Blending can select a different pipeline even for the same program.
        if(root!==scene&&items===list.alpha&&i===0)seen.clear();
        // Use the actual merged vertex layout. A single source mesh has a
        // different transform/instance shader and cannot prime the batch.
        let item=items[i],count=0;
        if(this.instanceBatches.size&&item.o.isInstancedMesh){
          count=prepareInstanceRun(this.instanceBatches,items,i,camera);
          if(count)item=this.instanceBatches.get(item.o).item;
        }else if(this.batches.size){
          count=prepareTransformRun(this.batches,items,i,camera);
          if(count)item=this.batches.get(item.o).batch.item;
        }
        i+=count||1;
        const {o,m,group}=item;
        if(!o.isMesh||m.wireframe||o.onBeforeRender!==Mesh.prototype.onBeforeRender||
           o.onAfterRender!==Mesh.prototype.onAfterRender)continue;
        const {program}=programs.prepare(m,o,frame,false);
        if(seen.has(program)||!program.isReady())continue;
        const range=o.geometry.drawRange;
        const start=Math.max(group?.start??0,range?.start??0);
        if(start+3>(group?.start??0)+(group?.count??Infinity)||start+3>(range?.start??0)+(range?.count??Infinity))continue;
        seen.add(program);
        this.submit({o,m,group:{start,count:3}},scene,camera,frame);
        if(root!==scene){
          // Queue a detached subset while other resources are prepared.
          // No CPU dependency on completion of the preceding triangle.
          gl.flush();
          yield;
          if(!valid())return;
        }else if(!(yield waitForSubmission(gl,signal,deadline))||!valid())return;
      }
    }finally{list.clear();}
  }
  renderShadow(scene,frame,list){
    drawShadow(this,frame,shadowCamera=>{
      const shadowFrame={key:0,local:[],directional:[],token:{},u:{viewMatrix:shadowCamera.matrixWorldInverse,
        projectionMatrix:shadowCamera.projectionMatrix,cameraPosition:shadowCamera.position}};
      frameList(list,scene,shadowCamera,true);
      const run=meshRun(list.opaque);
      for(const item of list.opaque)this.submit(item,scene,shadowCamera,shadowFrame,true,run);
      list.clear();
    },scene);
  }
  renderPass(scene,camera,{list,lights}){
    // With shadows disabled the light and visibility walks see the same
    // world state. Shadow callbacks can edit that state, so keep a late
    // visibility walk when shadow rendering is enabled.
    const separate=this.shadowMap.enabled;
    const frame=separate?collectLighting(scene,camera,this,null,lights)
      :frameList(list,scene,camera,false,this.batches,this,lights);
    // The outer pass owns its scratch until submission including any nested draws.
    // Captures and depth passes use independent inputs.
    frame.scratch=lights;
    if(frame.shadow)this.renderShadow(scene,frame,list);
    if(separate)frameList(list,scene,camera,false,this.batches);
    const {opaque,glass,alpha}=list;
    // One direct draw needs no grouping, capture, list iteration or closures.
    if(opaque.length===1&&!alpha.length&&!glass.length&&!this.instanceBatches.size&&!this.batches.size){
      this.clear(scene,frame);
      this.submit(opaque[0],scene,camera,frame);
      this.enableWrites();
      return;
    }
    const drawList=(list,f,capture,replay,regions)=>{
      const run=meshRun(list);
      const pass=this.batches.size?{capture,replay}:null;
      for(let i=0;i<list.length;){
        let item=list[i],count=0;
        if(this.instanceBatches.size&&item.o.isInstancedMesh){
          count=prepareInstanceRun(this.instanceBatches,list,i,camera);
          if(count)item=this.instanceBatches.get(item.o).item;
        }else if(this.batches.size){
          count=prepareTransformRun(this.batches,list,i,camera,pass);
          if(count)item=this.batches.get(item.o).batch.item;
        }
        if(!regions||neededForTransmission(regions,list,i,count||1))this.submit(item,scene,camera,f,false,run);
        i+=count||1;
      }
    };
    const drawOpaque=(f,capture,replay,regions)=>{
      this.clear(scene,f);
      drawList(opaque,f,capture,replay,regions);
    };
    if(glass.length){
      const target=this.activeTarget;
      const w=target?.width??this.gl.drawingBufferWidth,h=target?.height??this.gl.drawingBufferHeight;
      const scale=Math.min(1,(this.profile.compact?768:1536)/Math.max(w,h));
      if(scale===1&&this.textures.canCapture(target)&&!glass.some(hasRenderHook)){
        // A full-size linear target already has the exact camera and shading
        // needed by transmission. Keep all depth tests in the main pass.
        this.opaqueCopy??=new WebGLRenderTarget(1,1,{type:HalfFloatType,depthBuffer:false});
        drawOpaque(frame);
        frame.u.afOpaque=this.textures.captureColor(target,this.opaqueCopy);
      }else{
        this.capture??=new WebGLRenderTarget(1,1,{type:HalfFloatType});
        this.capture.setSize(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)));
        const stable=!opaque.some(hasRenderHook);
        const token=this.reuseCaptureTransforms&&stable?{frame:this.info.render.frame}:null;
        const regions=stable&&!glass.some(hasRenderHook)
          ?transmissionBounds(glass,camera,this.capture.width,this.capture.height,list):null;
        try{
          this.setRenderTarget(this.capture);
          const linear=this.reuseCaptureLighting&&stable&&!separate?captureLighting(frame,camera,this,lights)
            :collectLighting(scene,camera,this,null,lights.capture??={});
          for(const k of ['directionalShadowMap','afShadowClip','afShadowSettings'])linear.u[k]=frame.u[k];
          if(token)linear.capture=token;
          drawOpaque(linear,token,null,regions);
        }finally{this.setRenderTarget(target);}
        frame.u.afOpaque=this.capture.texture;
        if(token&&token.frame===this.info.render.frame)frame.replay=token;
        drawOpaque(frame,null,frame.replay);
      }
      frame.u.afViewport=new Vector2(w,h);
    }else drawOpaque(frame);
    for(const item of glass)this.submit(item,scene,camera,frame);
    drawList(alpha,frame);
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
    this.capture?.dispose();this.opaqueCopy?.dispose();this.background?.o.geometry.dispose();this.background?.m.dispose();if(!this.lost)this.release();
  }
}
