// Identical application shaders for both programs. World-space transforms
// keep the ordinary and instanced paths comparable at the same pose.
const vertexShader = `
varying vec3 worldNormal;
varying vec3 tint;
void main(){
  mat4 world = modelMatrix;
  #ifdef USE_INSTANCING
    world = modelMatrix * instanceMatrix;
  #endif
  tint = 0.52 + 0.37 * cos(vec3(0.1,2.1,4.1) + 0.31*world[3].x + 0.4*world[3].y);
  worldNormal = mat3(world) * normal;
  gl_Position = projectionMatrix * (viewMatrix * (world * vec4(position,1.0)));
}`;
const fragmentShader = `
varying vec3 worldNormal;
varying vec3 tint;
uniform vec4 finish;
void main(){
  vec3 n = normalize(worldNormal), key = normalize(vec3(-0.7,0.9,0.5));
  float diffuse = max(0.0,dot(n,key));
  float specular = pow(max(0.0,dot(n,normalize(key+vec3(0.,0.,1.)))),36.0);
  float rim = pow(1.0-clamp(n.z,0.,1.),3.0);
  vec3 light = finish.rgb * tint * (0.3 + 0.7*diffuse) + 0.6*specular + 0.24*rim;
  gl_FragColor = vec4(sqrt(max(vec3(0.0),light)),finish.a);
}`;
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

function shape(M) {
  const positions = [], normals = [], indices = [];
  const bands = 8, sides = 12;
  for (let i=0; i<=bands; i++) {
    const angle = Math.PI*(i/bands-.5), radius = Math.cos(angle);
    for (let j=0; j<sides; j++) {
      const a = 2*Math.PI*j/sides;
      const x = radius*Math.cos(a), y = Math.sin(angle), z = radius*Math.sin(a);
      positions.push(.62*x,.43*y,.48*z);
      normals.push(x/.62,y/.43,z/.48);
      if (i===bands) continue;
      const next = (j+1)%sides, p = i*sides+j, q = i*sides+next;
      if (i<bands-1) indices.push(p,p+sides,q+sides);
      if (i>0) indices.push(p,q+sides,q);
    }
  }
  const geometry = new M.BufferGeometry();
  geometry.setAttribute('position',new M.BufferAttribute(new Float32Array(positions),3));
  geometry.setAttribute('normal',new M.BufferAttribute(new Float32Array(normals),3));
  geometry.setIndex(new M.BufferAttribute(new Uint16Array(indices),1));
  geometry.boundingSphere = new M.Sphere(new M.Vector3(),.63);
  return geometry;
}

async function prepare(name, mode, gl, {width,height}) {
  const three = name==='three';
  const M = await import(three ? '/ref/three.module.js' : '/src/engine/index.js');
  const Renderer = three ? M.WebGLRenderer : M.AfterframeRenderer;
  const renderer = new Renderer({canvas:gl.canvas,context:gl,alpha:false,antialias:false});
  renderer.setSize(width,height,false);
  const scene = new M.Scene(), camera = new M.OrthographicCamera(-17,17,17*height/width,-17*height/width,1,60);
  const geometry = shape(M), count = 512;
  const retained = mode==='retained', instanced = mode==='instanced';
  const materials = Array.from({length:retained ? 8 : 1},(_,i)=>{
    const transparent = i%4===3;
    const finish = new Float32Array([1-.065*i,.95,.72+i*.035,transparent ? .55 : 1]);
    return new M.ShaderMaterial({vertexShader,fragmentShader,transparent,depthWrite:!transparent,
      toneMapped:false,uniforms:{finish:{value:finish}}});
  });
  const objects = [];
  if (instanced) {
    const batch = new M.InstancedMesh(geometry,materials[0],count);
    batch.boundingSphere = new M.Sphere(new M.Vector3(),20);
    batch.instanceMatrix.setUsage(M.DynamicDrawUsage);
    objects.push(batch);
  } else {
    for (let i=0; i<count; i++) objects.push(new M.Mesh(geometry,materials[i%materials.length]));
  }
  scene.add(...objects);
  const temp = new M.Object3D();
  function pose(step, initial=false) {
    camera.rotation.set(.035*Math.cos(step*.027),.105*Math.sin(step*.033),0);
    camera.position.set(0,0,20).applyQuaternion(camera.quaternion);
    if (retained && !initial) return;
    for (let i=0; i<count; i++) {
      const node = instanced ? temp : objects[i], phase = i*.31 + step*.031;
      node.position.set(i%32-15.5+.16*Math.sin(phase), (i>>5)-7.5+.2*Math.cos(phase),
        .8*Math.sin(phase+1.2)+.55*Math.sin(2.5*i));
      node.rotation.set(.26*Math.sin(phase),phase*.4,phase);
      if (instanced) {
        node.updateMatrix();
        objects[0].setMatrixAt(i,node.matrix);
      }
    }
  }
  pose(0,true);
  function draw() {
    if (instanced) objects[0].instanceMatrix.needsUpdate = true;
    renderer.render(scene,camera);
  }
  function dispose() {
    if (instanced) objects[0].dispose();
    for (const material of materials) material.dispose();
    geometry.dispose();
    renderer.dispose();
  }
  return {pose,draw,dispose};
}

async function check(gl, engine, mode, step) {
  let calls=0, transparent=0, triangles=0, bytes=0;
  const originals = new Map();
  function hook(key, verify) {
    const original = gl[key];
    originals.set(key,original);
    gl[key] = function(...args) { verify(...args); return original.apply(this,args); };
  }
  const instanced = mode==='instanced';
  for (const key of ['drawArrays','drawArraysInstanced','drawElements','drawElementsInstanced']) {
    hook(key,(primitive,indices,type,offset,copies=1)=>{
      const blend = gl.isEnabled(gl.BLEND);
      if (key!==(instanced?'drawElementsInstanced':'drawElements') || copies!==(instanced?512:1) ||
          indices!==504 || primitive!==gl.TRIANGLES || type!==gl.UNSIGNED_SHORT || offset!==0 ||
          !gl.isEnabled(gl.DEPTH_TEST) || gl.getParameter(gl.DEPTH_FUNC)!==gl.LEQUAL ||
          gl.getParameter(gl.DEPTH_WRITEMASK)===blend || !gl.isEnabled(gl.CULL_FACE) ||
          gl.getParameter(gl.CULL_FACE_MODE)!==gl.BACK || gl.getParameter(gl.FRONT_FACE)!==gl.CCW ||
          (blend && (gl.getParameter(gl.BLEND_SRC_RGB)!==gl.SRC_ALPHA ||
            gl.getParameter(gl.BLEND_DST_RGB)!==gl.ONE_MINUS_SRC_ALPHA ||
            gl.getParameter(gl.BLEND_EQUATION_RGB)!==gl.FUNC_ADD))) throw Error('Unexpected draw or raster state');
      calls++;
      if (blend) transparent++;
      triangles+=indices*copies/3;
    });
  }
  hook('bufferData',(_,data)=>{ bytes+=data.byteLength??data; });
  hook('bufferSubData',(_,offset,data,start=0,count=0)=>{ bytes+=(count||data.length-start)*data.BYTES_PER_ELEMENT; });
  try { engine.pose(step); engine.draw(); }
  finally { for (const [key,fn] of originals) gl[key]=fn; }
  if (calls!==(instanced?1:512) || transparent!==(mode==='retained'?128:0) ||
      triangles!==86016 || bytes!==(instanced?32768:0)) throw Error('Unexpected visibility, topology or upload');
  const {drawingBufferWidth:w,drawingBufferHeight:h} = gl;
  const rgba = new Uint8Array(w*h*4);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
  let covered=0;
  for (let i=0;i<rgba.length;i+=4) if (rgba[i]||rgba[i+1]||rgba[i+2]) covered++;
  if (covered<w*h*.3 || gl.getError()!==gl.NO_ERROR) throw Error('Empty image or WebGL error');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',rgba));
  return {step,calls,transparent,triangles,bytes,covered,hash:Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')};
}

async function measureGPU(gl,engine,queries) {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending=[], times=[];
  let disjoint=0;
  if (ext) for (let i=0;i<queries+30 && (i<queries || pending.length);i++) {
    await frame();
    if (i<queries) {
      engine.pose(i);
      const query=gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
      engine.draw();
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push(query);
    }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      disjoint++;
      for (const q of pending.splice(0)) gl.deleteQuery(q);
    }
    while (pending.length && gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)) {
      const q=pending.shift();
      times.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
      gl.deleteQuery(q);
    }
  }
  for (const q of pending) gl.deleteQuery(q);
  return {supported:!!ext,disjoint,dropped:ext?queries-times.length:0,times};
}

export async function run(name,mode,options) {
  const canvas=document.createElement('canvas');
  document.body.append(canvas);
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,stencil:false,premultipliedAlpha:false});
  if (!gl || !crossOriginIsolated) throw Error('Requires WebGL 2 and an isolated page');
  const engine=await prepare(name,mode,gl,options);
  try {
    if (gl.drawingBufferWidth!==options.width || gl.drawingBufferHeight!==options.height ||
        devicePixelRatio!==1 || gl.getParameter(gl.SAMPLES)) throw Error('Framebuffer mismatch');
    for (let i=0;i<3;i++) { await frame(); engine.pose(i); engine.draw(); }
    const images=[];
    for (const step of [0,37,89]) images.push(await check(gl,engine,mode,step));
    if (new Set(images.map(x=>x.hash)).size!==3) throw Error('Expected a moving scene');
    const result={images,renderer:gl.getParameter(gl.RENDERER)};
    if (!options.frames) return result;
    for (let i=0;i<options.warmup;i++) { await frame(); engine.pose(i); engine.draw(); }
    const submit=[],total=[],intervals=[];
    let previous=await frame();
    for (let i=0;i<options.frames;i++) {
      const begin=performance.now();
      engine.pose(i);
      const start=performance.now();
      engine.draw();
      const end=performance.now();
      submit.push(end-start);
      total.push(end-begin);
      const time=await frame();
      intervals.push(time-previous);
      previous=time;
    }
    const gpu=await measureGPU(gl,engine,options.queries);
    if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('Lost context or WebGL error');
    return {...result,submit,total,intervals,gpu};
  } finally { engine.dispose(); }
}

export {check, frame, prepare};
