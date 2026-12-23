// A static field of machined collars. The source mesh, per-instance data,
// projection, pixel shader and sampled camera positions are shared.
function collar() {
  const positions=[], normals=[], indices=[];
  const profile=[[.31,-.29],[.37,-.23],[.37,.22],[.32,.28],[.17,.28],[.13,.22],[.13,-.29]];
  for (let p=1;p<profile.length;p++) {
    const [r0,z0]=profile[p-1], [r1,z1]=profile[p];
    const len=Math.hypot(r1-r0,z1-z0), nr=(z1-z0)/len, nz=(r0-r1)/len;
    for (let i=0;i<=20;i++) {
      const a=i*Math.PI/10, x=Math.cos(a), y=Math.sin(a), base=positions.length/3;
      positions.push(r0*x,r0*y,z0,r1*x,r1*y,z1);
      normals.push(nr*x,nr*y,nz,nr*x,nr*y,nz);
      if (i<20) indices.push(base,base+2,base+1,base+1,base+2,base+3);
    }
  }
  return {positions:new Float32Array(positions), normals:new Float32Array(normals), indices:new Uint16Array(indices)};
}

const vertex = `
varying vec3 vNormal;
void main(){
  mat4 world = INSTANCE;
  vNormal = mat3(world) * normal;
  gl_Position = CLIP * (world * vec4(position,1.));
}`;
const fragment = `
precision highp float;
varying vec3 vNormal;
void main(){
  vec3 n=normalize(vNormal);
  float diffuse=max(0.,dot(n,normalize(vec3(.31,.56,.92))));
  float rim=pow(max(0.,dot(n,normalize(vec3(.22,.27,.95)))),18.);
  gl_FragColor=vec4(vec3(.22,.49,.75)*(.18+.76*diffuse)+vec3(.47,.37,.26)*rim,1.);
}`;

const next=()=>new Promise(r=>requestAnimationFrame(r));
const columns=80,rows=48,side=8,total=columns*rows;
function batches(split) {
  const sets=[];
  for(let y=-rows/2;y<rows/2;y+=side)for(let x=-columns/2;x<columns/2;x+=side){
    const matrices=new Float32Array(16*side*side);
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const k=16*(j*side+i), angle=.65+.15*Math.sin((x+i)*.18+(y+j)*.42);
      const c=Math.cos(angle),s=Math.sin(angle);
      matrices.set([1,0,0,0, 0,c,s,0, 0,-s,c,0, x+i+.5,y+j+.5,.5,1],k);
    }
    sets.push(matrices);
  }
  if(split)return sets;
  const all=new Float32Array(total*16);
  for(let i=0;i<sets.length;i++)all.set(sets[i],i*side*side*16);
  return [all];
}

async function setup(name,gl) {
  const [engine,mode]=name.split('-'), split=mode==='cells';
  const {positions,normals,indices}=collar(), sets=batches(split);
  if(engine==='babylon'){
    await new Promise((resolve,reject)=>{
      const tag=document.createElement('script');tag.onload=resolve;tag.onerror=reject;
      tag.src='/babylon.js';document.head.append(tag);
    });
    const B=globalThis.BABYLON;
    const renderer=new B.Engine(gl,false,{antialias:false,stencil:false},false);
    renderer.setHardwareScalingLevel(1);renderer.setSize(960,480);
    const scene=new B.Scene(renderer);scene.useRightHandedSystem=true;
    scene.clearColor=new B.Color4(0,0,0,1);
    const camera=new B.FreeCamera('camera',new B.Vector3(0,0,30),scene);
    camera.setTarget(B.Vector3.Zero());camera.minZ=.125;camera.maxZ=60;
    camera.mode=B.Camera.ORTHOGRAPHIC_CAMERA;camera.orthoLeft=-16;camera.orthoRight=16;
    camera.orthoTop=8;camera.orthoBottom=-8;
    const vertexSource=`precision highp float;
      attribute vec3 position,normal;
      attribute vec4 world0,world1,world2,world3;
      uniform mat4 projection,view;`+
      vertex.replace('INSTANCE','mat4(world0,world1,world2,world3)').replace('CLIP','(projection * view)');
    const material=new B.ShaderMaterial('metal',scene,{vertexSource,fragmentSource:fragment},
      {attributes:['position','normal','world0','world1','world2','world3'],uniforms:['projection','view']});
    material.sideOrientation=B.Material.CounterClockWiseSideOrientation;
    material.backFaceCulling=true;
    // Thin-instance streams attach to the geometry. Sharing it across cells
    // would leave every mesh pointing at the last cell's transform buffer.
    for(let i=0;i<sets.length;i++){
      const mesh=new B.Mesh('part'+i,scene);
      mesh.setVerticesData('position',positions,false,3);mesh.setVerticesData('normal',normals,false,3);
      mesh.setIndices(indices);mesh.material=material;
      mesh.sideOrientation=B.Material.CounterClockWiseSideOrientation;
      mesh.thinInstanceSetBuffer('matrix',sets[i],16,true);
      mesh.thinInstanceRefreshBoundingInfo(true);
    }
    await Promise.race([scene.whenReadyAsync(),new Promise((_,reject)=>setTimeout(()=>reject(Error('Shader timeout')),18000))]);
    return {draw(x,y){camera.position.x=x;camera.position.y=y;scene.render();},dispose(){scene.dispose();renderer.dispose();}};
  }
  const A=await import(engine==='afterframe'?'/af/engine/index.js':'/three/three.module.js');
  const Renderer=A.AfterframeRenderer??A.WebGLRenderer;
  const renderer=new Renderer({canvas:gl.canvas,context:gl,alpha:false,antialias:false,stencil:false});
  renderer.setPixelRatio(1);renderer.setSize(960,480,false);
  const scene=new A.Scene(), camera=new A.OrthographicCamera(-16,16,8,-8,.125,60);
  const geometry=new A.BufferGeometry();
  geometry.setAttribute('position',new A.BufferAttribute(positions,3));
  geometry.setAttribute('normal',new A.BufferAttribute(normals,3));
  geometry.setIndex(new A.BufferAttribute(indices,1));
  const material=new A.MeshBasicMaterial();
  material.onBeforeCompile=shader=>{
    shader.vertexShader=vertex.replace('INSTANCE','instanceMatrix').replace('CLIP','(projectionMatrix * viewMatrix)');
    shader.fragmentShader=fragment;
  };
  let cells,view;
  const meshes=sets.map(matrices=>{
    const mesh=new A.InstancedMesh(geometry,material,matrices.length/16);
    mesh.instanceMatrix.array.set(matrices);mesh.instanceMatrix.needsUpdate=true;
    if(mode==='compact'||mode==='refined'){
      cells=A.partitionInstances(mesh,{cellSize:side,displacement:0});
      view=cells.createView({refine:mode==='refined'});scene.add(view.mesh);
    }else scene.add(mesh);
    return mesh;
  });
  return {
    draw(x,y){camera.position.set(x,y,30);view?.update(camera);renderer.render(scene,camera);},
    dispose(){view?.dispose();cells?.dispose();for(const mesh of meshes)mesh.dispose();geometry.dispose();material.dispose();renderer.dispose();}
  };
}

export async function run(name,options) {
  const canvas=document.createElement('canvas');canvas.width=960;canvas.height=480;document.body.append(canvas);
  const gl=canvas.getContext('webgl2',{antialias:false,alpha:false,stencil:false,preserveDrawingBuffer:false,premultipliedAlpha:false});
  if(!crossOriginIsolated||!gl||gl.drawingBufferWidth!==960||gl.drawingBufferHeight!==480||
      devicePixelRatio!==1||gl.getContextAttributes().antialias||gl.getContextAttributes().alpha||
      gl.getContextAttributes().stencil)throw Error('Inconsistent context or clock quality');
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if(!ext)throw Error('No GPU timing');
  const debug=gl.getExtension('WEBGL_debug_renderer_info');
  const renderer=gl.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
  const scene=await setup(name,gl);
  const {samples,repeat}=options;
  const draw=t=>scene.draw(((t%160)-80)*.25,((t%80)-40)*.25);
  function capture(t){
    let calls=0,triangles=0,raster;
    const drawGL=gl.drawElementsInstanced;
    gl.drawElementsInstanced=function(mode,count,type,offset,n){
      if(mode!==gl.TRIANGLES||count!==720||type!==gl.UNSIGNED_SHORT||offset!==0)
        throw Error('Unexpected geometry');
      raster??={cull:gl.isEnabled(gl.CULL_FACE),side:gl.getParameter(gl.CULL_FACE_MODE),
        front:gl.getParameter(gl.FRONT_FACE),depth:gl.isEnabled(gl.DEPTH_TEST),blend:gl.isEnabled(gl.BLEND),
        depthWrite:gl.getParameter(gl.DEPTH_WRITEMASK),depthFunc:gl.getParameter(gl.DEPTH_FUNC),
        samples:gl.getParameter(gl.SAMPLES)};
      calls++;triangles+=count*n/3;
      return drawGL.call(this,mode,count,type,offset,n);
    };
    try{draw(t);}finally{gl.drawElementsInstanced=drawGL;}
    const bytes=new Uint8Array(960*480*4);
    gl.readPixels(0,0,960,480,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    let hash=2166136261, covered=0;
    for(let i=0;i<bytes.length;i+=4){
      const rgb=(bytes[i]<<16)|(bytes[i+1]<<8)|bytes[i+2];
      if(rgb)covered++;
      hash=Math.imul(hash^rgb,16777619);
    }
    if(!calls||!triangles||covered<1e5||gl.getError())throw Error('Invalid rendering '+JSON.stringify({calls,triangles,covered}));
    return {t,hash:(hash>>>0).toString(16),covered,calls,triangles,raster};
  }
  const pending=[],gpu=[],cpu=[];
  try{
    for(let i=0;i<5;i++){await next();draw(i);}
    const validation=[0,21,66,100,138].map(capture);
    for(let i=0;i<10;i++){await next();for(let j=0;j<repeat;j++)draw(i*repeat+j);}
    for(let i=0;i<samples+120&&(i<samples||pending.length);i++){
      await next();
      if(i<samples){
        const q=gl.createQuery();pending.push(q);
        gl.beginQuery(ext.TIME_ELAPSED_EXT,q);const start=performance.now();
        try {for(let j=0;j<repeat;j++)draw(i*repeat+j);}finally{gl.endQuery(ext.TIME_ELAPSED_EXT);}
        cpu.push((performance.now()-start)/repeat);gl.flush();
      }
      if(gl.getParameter(ext.GPU_DISJOINT_EXT)||gl.isContextLost())throw Error('Invalid timer');
      while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
        const q=pending.shift(),ms=gl.getQueryParameter(q,gl.QUERY_RESULT)/repeat/1e6;
        gl.deleteQuery(q);
        if(!(ms>0&&Number.isFinite(ms)))throw Error('Missing timer');
        gpu.push(ms);
      }
    }
    if(gpu.length!==samples||gl.getError()||gl.isContextLost()||gl.getParameter(ext.GPU_DISJOINT_EXT))throw Error('Incomplete sample');
    return {renderer,name,validation,gpu,cpu};
  }finally{for(const q of pending)gl.deleteQuery(q);scene.dispose();}
}
