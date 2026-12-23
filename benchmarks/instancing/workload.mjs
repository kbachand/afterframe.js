// A single indexed unit cube. The exact same bytes are provided to every engine.
function cube() {
  const positions = [], normals = [], indices = [];
  for (let axis = 0; axis < 3; axis++) for (const sign of [1, -1]) {
    const offset = positions.length / 3;
    for (const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      const n = [0,0,0], p = [0,0,0];
      n[axis] = sign;
      p[axis] = sign * .5;
      p[(axis+1)%3] = u * sign * .5;
      p[(axis+2)%3] = v * .5;
      positions.push(...p); normals.push(...n);
    }
    for (const i of [0,1,2,0,2,3]) indices.push(offset+i);
  }
  return {position:new Float32Array(positions),normal:new Float32Array(normals),index:new Uint16Array(indices)};
}

const vertexBody = `
varying vec3 vLightingNormal;
void main() {
  mat4 model = BATCH_TRANSFORM;
  vLightingNormal = mat3(model) * normal;
  gl_Position = VIEW_PROJECTION * (model * vec4(position,1.0));
}`;
const fragment = `
precision highp float;
varying vec3 vLightingNormal;
void main() {
  vec3 n = normalize(vLightingNormal);
  float light = 0.20 + 0.80 * max(0.0,dot(n,normalize(vec3(-0.35,0.55,0.75))));
  gl_FragColor = vec4(vec3(0.29,0.67,0.92)*light,1.0);
}`;

// Rotate and translate every instance independently. All engines render the
// same sequence of poses, including at different frame rates.
function pose(matrices, frame, columns, rows) {
  const angle = frame*.021, alpha = -.42, tilt = Math.cos(alpha), lift = Math.sin(alpha);
  const scale = .58;
  for (let i=0; i<columns*rows; i++) {
    const a = angle + .11*i, c = Math.cos(a), s = Math.sin(a), k = i*16;
    matrices[k] = c*scale; matrices[k+1] = 0; matrices[k+2] = -s*scale; matrices[k+3] = 0;
    matrices[k+4] = s*lift*scale; matrices[k+5] = tilt*scale; matrices[k+6] = c*lift*scale; matrices[k+7] = 0;
    matrices[k+8] = s*tilt*scale; matrices[k+9] = -lift*scale; matrices[k+10] = c*tilt*scale; matrices[k+11] = 0;
    matrices[k+12] = i%columns - columns/2 + .5;
    matrices[k+13] = Math.floor(i/columns) - rows/2 + .5 + .04*s;
    matrices[k+14] = .08*c; matrices[k+15] = 1;
  }
}

async function prepare(name,gl,options) {
  const {width,height,columns,rows} = options, count = columns * rows;
  const {position, normal, index} = cube(), canvas = gl.canvas;
  if (name === 'babylon') {
    await new Promise((accept,reject) => {
      const script = document.createElement('script');
      script.onload = accept; script.onerror = reject; script.src='/babylon.js'; document.head.append(script);
    });
    const B = globalThis.BABYLON;
    const engine = new B.Engine(gl,false,{antialias:false,stencil:false,doNotHandleContextLost:false},false);
    engine.setHardwareScalingLevel(1);
    engine.setSize(width,height);
    const scene = new B.Scene(engine);
    scene.useRightHandedSystem = true;
    scene.clearColor = new B.Color4(0,0,0,1);
    const camera = new B.FreeCamera('ortho',new B.Vector3(0,0,30),scene);
    camera.setTarget(B.Vector3.Zero()); camera.minZ=.1; camera.maxZ=60;
    camera.mode=B.Camera.ORTHOGRAPHIC_CAMERA;
    camera.orthoLeft=-columns/2; camera.orthoRight=columns/2;
    camera.orthoBottom=-rows/2; camera.orthoTop=rows/2;
    const mesh = new B.Mesh('batch',scene);
    mesh.setVerticesData('position',position,false,3); mesh.setVerticesData('normal',normal,false,3);
    mesh.setIndices(index); mesh.alwaysSelectAsActiveMesh=true;
    const matrices=new Float32Array(count*16);
    pose(matrices,0,columns,rows);
    mesh.thinInstanceSetBuffer('matrix',matrices,16,false);
    const vertex = `precision highp float;
      attribute vec3 position,normal;
      attribute vec4 world0,world1,world2,world3;
      uniform mat4 projection,view;
    ` + vertexBody.replace('BATCH_TRANSFORM','mat4(world0,world1,world2,world3)').replace('VIEW_PROJECTION','(projection * view)');
    const material = new B.ShaderMaterial('diffuse',scene,{vertexSource:vertex,fragmentSource:fragment},
      {attributes:['position','normal','world0','world1','world2','world3'],uniforms:['projection','view']});
    mesh.material=material;
    material.backFaceCulling=true;
    mesh.sideOrientation=B.Material.CounterClockWiseSideOrientation;
    material.sideOrientation=B.Material.CounterClockWiseSideOrientation;
    await Promise.race([scene.whenReadyAsync(),new Promise((_,reject)=>setTimeout(()=>reject(Error('Scene compilation timeout')),14000))]);
    return {matrices,draw() {mesh.thinInstanceBufferUpdated('matrix'); scene.render();},
      release(){scene.dispose();engine.dispose();}};
  }
  const M = await import(name === 'afterframe' ? '/af/engine/index.js' : '/three/three.module.js');
  const Renderer = name === 'afterframe' ? M.AfterframeRenderer : M.WebGLRenderer;
  const renderer = new Renderer({canvas,context:gl,alpha:false,antialias:false,stencil:false});
  renderer.setPixelRatio(1); renderer.setSize(width,height,false);
  const scene = new M.Scene();
  const camera=new M.OrthographicCamera(-columns/2,columns/2,rows/2,-rows/2,.1,60);
  camera.position.z=30;
  const geometry=new M.BufferGeometry();
  geometry.setAttribute('position',new M.BufferAttribute(position,3));
  geometry.setAttribute('normal',new M.BufferAttribute(normal,3));
  geometry.setIndex(new M.BufferAttribute(index,1));
  const vertexShader=vertexBody.replace('BATCH_TRANSFORM','instanceMatrix').replace('VIEW_PROJECTION','(projectionMatrix * viewMatrix)');
  const material=new M.ShaderMaterial({vertexShader,fragmentShader:fragment,toneMapped:false});
  const mesh=new M.InstancedMesh(geometry,material,count);
  mesh.instanceMatrix.setUsage(M.DynamicDrawUsage);mesh.frustumCulled=false;scene.add(mesh);
  const matrices=mesh.instanceMatrix.array;
  return {matrices,draw(){mesh.instanceMatrix.needsUpdate=true;renderer.render(scene,camera);},
    release(){mesh.dispose();geometry.dispose();material.dispose();renderer.dispose();}};
}

// Inspect real commands only on validation frames. Browser API wrappers are
// restored before warm-up and never run in a timed submission.
function validate(gl, draw, count) {
  const calls = [], uploads = [], originals = new Map();
  let raster;
  const watch = (name, inspect) => {
    const fn=gl[name]; originals.set(name,fn);
    gl[name]=function(...args) {inspect(...args);return fn.apply(this,args);};
  };
  for (const name of ['drawElementsInstanced','drawArraysInstanced','drawElements','drawArrays']) {
    watch(name,(...args)=>{raster={cull:gl.isEnabled(gl.CULL_FACE),side:gl.getParameter(gl.CULL_FACE_MODE),front:gl.getParameter(gl.FRONT_FACE),depth:gl.isEnabled(gl.DEPTH_TEST),blend:gl.isEnabled(gl.BLEND),depthWrite:gl.getParameter(gl.DEPTH_WRITEMASK),depthFunc:gl.getParameter(gl.DEPTH_FUNC),samples:gl.getParameter(gl.SAMPLES)};calls.push([name,...args]);});
  }
  watch('bufferSubData',(target,offset,src,start=0,n)=>uploads.push([target,offset,(n||src.length-start)*src.BYTES_PER_ELEMENT]));
  watch('bufferData',(target,src)=>uploads.push([target,0,src.byteLength??src]));
  try {draw();} finally {for(const [name,fn] of originals)gl[name]=fn;}
  const cmd = calls[0];
  if (calls.length!==1 || cmd[0]!=='drawElementsInstanced'||cmd[1]!==gl.TRIANGLES||cmd[2]!==36||cmd[3]!==gl.UNSIGNED_SHORT||cmd[4]!==0||cmd[5]!==count) {
    throw Error('Unexpected draw stream '+JSON.stringify(calls));
  }
  if (!uploads.some(([target,offset,bytes])=>target===gl.ARRAY_BUFFER&&offset===0&&bytes===count*64)) {
    throw Error('Missing matrix upload '+JSON.stringify(uploads));
  }
  const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
  gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  const error=gl.getError(); if(error!==gl.NO_ERROR)throw Error('WebGL error '+error);
  let covered=0,hash=2166136261,sample='';
  const colors = new Set();
  for(let k=0;k<pixels.length;k+=4){
    const rgb=(pixels[k]<<16)|(pixels[k+1]<<8)|pixels[k+2];
    if(rgb!==0)covered++;
    colors.add(rgb);hash=Math.imul(hash^rgb,16777619);
    if(k%20===0 && Math.floor(k/4/gl.drawingBufferWidth)%5===0)sample+=String.fromCharCode(pixels[k],pixels[k+1],pixels[k+2]);
  }
  const coverage=4*covered/pixels.length;
  if(coverage<.23||coverage>.84||colors.size<10)throw Error('Missing scene or lighting '+JSON.stringify({coverage,colors:colors.size}));
  return {raster,draws:calls.length,triangles:count*12,uploadedBytes:uploads.reduce((n,a)=>n+a[2],0),coverage,colors:colors.size,hash:(hash>>>0).toString(16),sample:btoa(sample)};
}

const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
async function timerSamples(gl, draw, samples) {
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if(!ext || !samples)return {supported:!!ext,values:[]};
  const pending=[], values=[];let disjoint=0;
  for(let i=0;i<samples+32 && (i<samples||pending.length);i++){
    await nextFrame();
    if(i<samples){
      const q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);
      draw(i);gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push(q);
    }
    if(gl.getParameter(ext.GPU_DISJOINT_EXT)){
      disjoint++;
      for(const q of pending.splice(0))gl.deleteQuery(q);
    }
    while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
      const q=pending.shift();values.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);gl.deleteQuery(q);
    }
  }
  for(const q of pending)gl.deleteQuery(q);
  return {supported:true,disjoint,dropped:pending.length,values};
}

export async function run(name, options){
  const {columns,rows,width,height,warmup,frames,gpuSamples}=options;
  const canvas=document.createElement('canvas'); canvas.width=width;canvas.height=height;document.body.append(canvas);
  const gl=canvas.getContext('webgl2',{antialias:false,alpha:false,stencil:false,depth:true,preserveDrawingBuffer:false,premultipliedAlpha:false});
  if(!gl)throw Error('WebGL2 unavailable');
  const device=gl.getExtension('WEBGL_debug_renderer_info');
  const renderer=device?gl.getParameter(device.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
  const engine=await prepare(name,gl,options);
  const render=i=>{pose(engine.matrices,i,columns,rows);engine.draw();};
  try {
    if(gl.drawingBufferWidth!==width||gl.drawingBufferHeight!==height||devicePixelRatio!==1)throw Error('Unequal framebuffer');
    for(let i=0;i<5;i++){await nextFrame();render(i);}
    const validation=[0,19].map(i=>validate(gl,()=>render(i),columns*rows));
    if(validation[0].hash===validation[1].hash)throw Error('Instance data did not move');
    if(!frames)return {name,renderer,validation,context:gl.getContextAttributes(),isolation:crossOriginIsolated};
    for(let i=0;i<warmup;i++){await nextFrame();render(i);}
    const submit=[],cpu=[],intervals=[];
    let previous=await nextFrame();
    for(let i=0;i<frames;i++){
      const t=performance.now();pose(engine.matrices,i,columns,rows);
      const start=performance.now();engine.draw();const end=performance.now();
      submit.push(end-start);cpu.push(end-t);
      const frame=await nextFrame();
      intervals.push(frame-previous);previous=frame;
    }
    const gpu=await timerSamples(gl,render,gpuSamples);
    if(gl.getError()!==gl.NO_ERROR||gl.isContextLost())throw Error('WebGL error or context loss');
    return {name,renderer,validation,context:gl.getContextAttributes(),isolation:crossOriginIsolated,submit,cpu,intervals,gpu};
  }finally{engine.release();}
}
