import {AdditiveBlending,BackSide,DoubleSide} from './constants.js';

// Use the built-in getters so genuine foreign-realm views work and an own
// .buffer or Symbol.toStringTag cannot disguise shared or overlapping storage.
const typedArray = Object.getPrototypeOf(Float32Array.prototype);
const viewGetter = name => Object.getOwnPropertyDescriptor(typedArray, name).get;
const viewType = viewGetter(Symbol.toStringTag), viewLength = viewGetter('length');
const viewBuffer = viewGetter('buffer'), viewOffset = viewGetter('byteOffset');
const bufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;

// Also used for custom attribute channels. Ignore shadowed view properties.
export function floatStorage(value) {
  const buffer = viewBuffer.call(value);
  try { bufferLength.call(buffer); } catch {
    throw new TypeError('Fiber vectors require non-shared ArrayBuffer storage');
  }
  if (viewType.call(value) !== 'Float32Array') throw new TypeError('Expected Float32Array storage');
  const start = viewOffset.call(value);
  return {buffer, start, end: start + viewLength.call(value) * Float32Array.BYTES_PER_ELEMENT};
}

export function bindVector(value, width, slot, ranges) {
  if (viewType.call(value) !== 'Float32Array' || viewLength.call(value) !== width ||
      !typedArray.every.call(value, Number.isFinite)) {
    throw new TypeError('Expected a finite Float32Array of length ' + width + ' for ' + slot);
  }
  const {buffer, start, end} = floatStorage(value);
  for (const range of ranges) {
    if (range.buffer === buffer && range.start < end && start < range.end) {
      throw new TypeError('Fiber vector storage must not overlap');
    }
  }
  ranges.push({buffer, start, end});
}

// A fiber is a retained connection. Timeline slots are explicit references
// to numeric uniform cells. No property paths, evaluation or global registry.
export function createFiber(timeline, slots) {
  const bindings = timeline?.fibers;
  if (!Array.isArray(bindings) || !bindings.length || bindings.length > 64 ||
      typeof timeline.sample !== 'function' || !Array.isArray(timeline.trackNames) ||
      !slots || typeof slots !== 'object') throw new TypeError('Expected a timeline with fiber bindings and an input table');
  const seen = new Set([slots]), destinations = new Set(), connections = [], ranges = [];
  for (const binding of bindings) {
    if (!binding || typeof binding !== 'object' || !Object.hasOwn(binding, 'slot') ||
        Object.keys(binding).length !== 2) throw new TypeError('Malformed fiber binding');
    const {slot} = binding, vector = Object.hasOwn(binding, 'tracks');
    const names = vector ? binding.tracks : [binding.track];
    if (typeof slot !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(slot) ||
        slot.startsWith('gl_') || slot.includes('__') || slot === 'constructor' || slot === 'prototype' ||
        destinations.has(slot) || !Array.isArray(names) || names.length < (vector ? 2 : 1) ||
        names.length > 4 || Object.keys(names).length !== names.length ||
        vector === Object.hasOwn(binding, 'track')) throw new TypeError('Malformed fiber binding');
    destinations.add(slot);
    for (let i = 0; i < names.length; i++) {
      if (!Object.hasOwn(names, i) || typeof names[i] !== 'string' ||
          !timeline.trackNames.includes(names[i])) throw new RangeError('Unknown fiber track');
    }
    if (!Object.hasOwn(slots, slot)) throw new RangeError('Unbound fiber input ' + slot);
    const cell = slots[slot];
    if (!cell || !Object.hasOwn(cell, 'value') || seen.has(cell)) {
      throw new TypeError('Expected a distinct input cell for ' + slot);
    }
    seen.add(cell);
    const value = cell.value, descriptor = Object.getOwnPropertyDescriptor(cell, 'value');
    if (vector) {
      bindVector(value, names.length, slot, ranges);
    } else {
      if (!Number.isFinite(value) || (!descriptor.writable && !descriptor.set)) {
        throw new TypeError('Expected a writable scalar cell for ' + slot);
      }
    }
    // Stage in float32 for vectors, keeping scalar samples at source precision.
    // A single sample can drive many cells without allocating intermediate arrays.
    connections.push({cell, setter: !!descriptor.set, changed: false, track: names[0], names: vector ? names.slice() : null,
      target: vector ? value : null, pending: vector ? new Float32Array(names.length) : null, scalar: 0});
  }
  let disposed = false;
  const scratch = {};
  return {
    sample(time, output = scratch) {
      if (disposed) throw new Error('Fiber is disconnected');
      if (seen.has(output)) throw new TypeError('Fiber output cannot alias the input table or its cells');
      const values = timeline.sample(time, output);
      // Validate the complete sample before exposing a partial update.
      for (let i = 0; i < connections.length; i++) {
        const c = connections[i];
        if (!c.target) {
          c.scalar = values[c.track];
          if (!Number.isFinite(c.scalar)) throw new RangeError('Nonfinite fiber sample');
          const previous = c.cell.value;
          c.changed = !Object.is(previous, c.scalar);
          if (c.changed && (!Object.hasOwn(c.cell, 'value') || typeof previous !== 'number' ||
              (!c.setter && Object.isFrozen(c.cell)))) throw new TypeError('Invalid scalar fiber destination');
          continue;
        }
        if (c.cell.value !== c.target || viewLength.call(c.target) !== c.names.length) {
          throw new TypeError('Fiber vector storage changed. Reconnect the input cell');
        }
        for (let j = 0; j < c.names.length; j++) {
          const value = values[c.names[j]];
          if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) throw new RangeError('Nonfinite fiber sample');
          c.pending[j] = value;
        }
      }
      for (let i = 0; i < connections.length; i++) {
        const c = connections[i];
        if (c.target) {
          for (let j = 0; j < c.names.length; j++) {
            if (!Object.is(c.target[j], c.pending[j])) c.target[j] = c.pending[j];
          }
        } else if (c.changed) c.cell.value = c.scalar;
      }
      return values;
    },
    dispose() { disposed = true; connections.length = 0; seen.clear(); }
  };
}

// Resolve source ownership once for a linked program/material variant.
// Locations, vector snapshots and texture units are shared by the program.
// Each variant holds its own cells. Per-pass uniforms remember which pass
// last supplied them, even if an intervening material overrides one.
export function linkProgramInputs(uniforms, custom, material, initial, program) {
  const pass = [], draw = [], local = [], cells = [], samplers = [];
  let wholePass = true;
  let bump = -1, roughness = -1;
  for (const input of uniforms) {
    const {name, texture, perFrame} = input;
    const supplied = Object.hasOwn(custom, name);
    if (texture) {
      const source = supplied ? custom : Object.hasOwn(initial, name) ? null : material;
      if (input.single2D && !supplied && source === material && material?.isMeshStandardMaterial === true) {
        if (name === 'bumpMap') bump = samplers.length;
        if (name === 'roughnessMap') roughness = samplers.length;
      }
      samplers.push({name, write:input.write, source, supplied});
    } else if (supplied) {
      cells.push(input);
      if (perFrame) wholePass = false;
    } else if (perFrame) pass.push(input);
    else if (Object.hasOwn(initial, name)) draw.push(input);
    else local.push(input);
  }
  // Driver reflection order varies. Never renumber other samplers, including
  // any between the two maps. The material may replace either map at any draw.
  const first = Math.min(bump, roughness), second = first < 0 ? -1 : Math.max(bump, roughness);
  function writePass(values, token) {
    // A complete pass belongs to the linked program, shared across materials.
    // Invalidate before writing so a nested pass or a failed upload can't
    // leave an older pass marked complete. Sparse passes retry missing fields.
    if (program) program.passToken = null;
    let complete = wholePass;
    for (let i = 0; i < pass.length; i++) {
      const field = pass[i];
      if (field.token === token) continue;
      const value = values[field.name];
      if (value != null) { field.write(value); field.token = token; }
      else complete = false;
    }
    if (program && complete) program.passToken = token;
  }
  // Meshes with a single model transform and an optional surface parameter
  // can bind directly, with no per-draw layout walk. Read the cell after
  // the matrix upload, as callbacks can replace it or change its value.
  if (draw.length===1 && draw[0].name==='modelMatrix' && wholePass && !local.length &&
      !samplers.length && cells.length<=1) {
    const matrix=draw[0], cell=cells[0], name=cell?.name;
    return (values, token, batch) => {
      if (pass.length && (!token || program?.passToken !== token)) writePass(values,token);
      const model=values.modelMatrix;
      if (model != null) matrix.write(model,batch);
      if (cell) {
        const value=custom[name]?.value ?? values[name] ?? material[name];
        if (value != null) cell.write(value);
      }
    };
  }
  return (values, token, batch) => {
    if (pass.length && (!token || program?.passToken !== token)) writePass(values,token);
    for (let i = 0; i < draw.length; i++) {
      const field = draw[i], value = values[field.name];
      if (value != null) field.write(value, batch);
    }
    for (let i = 0; i < local.length; i++) {
      const field = local[i], value = material[field.name];
      if (value != null) field.write(value);
    }
    for (let i = 0; i < cells.length; i++) {
      const field = cells[i], name = field.name;
      // A surface may replace the entire uniform cell between draws.
      const value = custom[name]?.value ?? values[name] ?? material[name];
      if (field.perFrame) {
        if (program) program.passToken = null;
        field.token = null;
      }
      if (value != null) field.write(value);
    }
    let detail;
    for (let i = 0; i < samplers.length; i++) {
      const {name, write, source, supplied} = samplers[i];
      const value = supplied ? source[name]?.value : (source ?? values)[name];
      if (i === first) detail = value;
      // Keep the regular writer so a version change or binding invalidation
      // is respected even when both uniforms currently select the same unit.
      write(value, i === second && value === detail && value?.isTexture === true &&
        !value.isDepthTexture && !value.isRenderTargetTexture ? first : i);
    }
  };
}

// A program can alternate named components and packed views. Match the
// setter's source and width so a color never probes a fourth component.
function vectorWriter(gl, location, type) {
  let x, y, z, w;
  if(type===gl.FLOAT_VEC2) return v=>{
    const vx=v.x, named=vx!==undefined;
    const a=named?vx:v[0], b=named?v.y:v[1];
    if(Object.is(a,x)&&Object.is(b,y))return;
    if(named)gl.uniform2f(location,a,b);
    else gl.uniform2fv(location,v);
    x=a;y=b;
  };
  if(type===gl.FLOAT_VEC3) return v=>{
    const r=v.r, vx=r===undefined?v.x:r, named=vx!==undefined;
    const a=named?vx:v[0], b=r!==undefined?v.g:named?v.y:v[1], c=r!==undefined?v.b:named?v.z:v[2];
    if(Object.is(a,x)&&Object.is(b,y)&&Object.is(c,z))return;
    if(named)gl.uniform3f(location,a,b,c);
    else gl.uniform3fv(location,v);
    x=a;y=b;z=c;
  };
  return v=>{
    const vx=v.x, named=vx!==undefined;
    const a=named?vx:v[0], b=named?v.y:v[1], c=named?v.z:v[2], d=named?v.w:v[3];
    if(Object.is(a,x)&&Object.is(b,y)&&Object.is(c,z)&&Object.is(d,w))return;
    if(named)gl.uniform4f(location,a,b,c,d);
    else gl.uniform4fv(location,v);
    x=a;y=b;z=c;w=d;
  };
}

// Rows are stored independently in the program. An affine transform usually
// changes only the first three. Always handle the full projective case,
// including a return to affine, without switching programs or losing precision.
function modelRowsWriter(gl, location, size) {
  const rows = new Float32Array(16);
  let initialized = false;
  return matrix => {
    const a = matrix.elements;
    let end = initialized ? 0 : size;
    for (let i = 0; i < size; i++) {
      const j = i * 4;
      const x = Math.fround(a[i]), y = Math.fround(a[i+4]);
      const z = Math.fround(a[i+8]), w = Math.fround(a[i+12]);
      if (Object.is(rows[j],x) && Object.is(rows[j+1],y) &&
          Object.is(rows[j+2],z) && Object.is(rows[j+3],w)) continue;
      rows[j] = x; rows[j+1] = y; rows[j+2] = z; rows[j+3] = w;
      if (initialized) end = i+1;
    }
    if (end) {
      initialized = false;
      gl.uniform4fv(location, rows, 0, end * 4);
      initialized = true;
    }
  };
}

// Select a native WebGL setter once per active input. Never query a
// uniform location on a hot draw. All snapshots belong to the linked
// program and are discarded with its WebGL context.
export function reflectGPUInputs(gl,p,tex,packedModel=false,slotIndexed=false){
  const total=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS),output=[];
  for(let i=0;i<total;i++){
    const {name:full,type,size}=gl.getActiveUniform(p,i);
    const name=full.replace(/\[0\]$/,''),l=gl.getUniformLocation(p,full);
    if(l==null)continue;
    if(packedModel && name==='afModelRows'){
      output.push({name:'modelMatrix', write:modelRowsWriter(gl,l,size), perFrame:false, texture:false});
      continue;
    }
    let write;
    switch(type){
      case gl.INT:case gl.BOOL:write=v=>gl.uniform1i(l,v);break;
      case gl.FLOAT:if(size>1)write=v=>gl.uniform1fv(l,v);break;
      case gl.FLOAT_VEC2:case gl.FLOAT_VEC3:case gl.FLOAT_VEC4:break;
      case gl.FLOAT_MAT3:write=v=>gl.uniformMatrix3fv(l,false,v.elements??v);break;
      case gl.FLOAT_MAT4:write=v=>gl.uniformMatrix4fv(l,false,v.elements??v);break;
      case gl.SAMPLER_2D:case gl.SAMPLER_2D_SHADOW:break;
      default:throw Error('Unsupported active uniform '+name+' ('+type+')');
    }
    // Only shorten renderer-owned streams for programs proven to index by
    // afTransformSlot. A custom uniform cell always uses its full input.
    if(size>1&&(type===gl.FLOAT_MAT4||type===gl.FLOAT_MAT3)){
      const field=type===gl.FLOAT_MAT3 ? (name==='afNormals'?'normals':null)
        : name==='afViews'?'views':name==='afWorlds'?'worlds':null;
      if(field){
        const width=type===gl.FLOAT_MAT3?9:16, full=write;
        // Fixed ranges can start late in a sparse batch. Resolve a bounded
        // set of destinations at link time, never on the first visible draw.
        const blocks=[l];
        if(slotIndexed)for(let i=8;i<size;i+=8)blocks.push(gl.getUniformLocation(p,name+'['+i+']'));
        write=(v,batch)=>{
          const count=batch?.liveSlots;
          if(!Number.isInteger(count)||count<=0||count>size||batch[field]!==v||v.length!==size*width){
            full(v);
            return;
          }
          // WebGL 2 takes offsets and lengths in floats, not bytes.
          const block=batch.firstSlot>>>3;
          const start=block*8<count&&blocks[block]!=null?block*8:0;
          if(!start&&count===size){full(v);return;}
          const location=start?blocks[block]:l;
          if(width===9)gl.uniformMatrix3fv(location,false,v,start*width,(count-start)*width);
          else gl.uniformMatrix4fv(location,false,v,start*width,(count-start)*width);
        };
      }
    }
    if(size>1&&[gl.FLOAT,gl.FLOAT_VEC2,gl.FLOAT_VEC3,gl.FLOAT_VEC4].includes(type)){
      const width=type===gl.FLOAT?1:type===gl.FLOAT_VEC2?2:type===gl.FLOAT_VEC3?3:4;
      const scratch=new Float32Array(size*width),upload=gl['uniform'+width+'fv'].bind(gl,l);
      // Cache only small arrays. For large streams the comparison can cost
      // more than the upload. Copy the supplied precision to avoid rounding
      // a JS number when comparing subsequent frames.
      const prior=scratch.length<=64?new Float64Array(scratch.length).fill(NaN):null;
      write=values=>{
        if(typeof values[0]!=='number'){
          for(let j=0;j<size;j++)values[j].toArray(scratch,j*width);
          values=scratch;
        }
        if(prior&&values.length===prior.length){
          let j=0;
          while(j<prior.length&&prior[j]===values[j])j++;
          if(j===prior.length)return;
          prior.set(values);
        }else prior?.fill(NaN);
        upload(values);
      };
    }
    // Uniforms persist on a linked program, even across other program binds.
    // Cache components rather than object identity: scene values mutate in place.
    if(type===gl.SAMPLER_2D||type===gl.SAMPLER_2D_SHADOW){
      let assigned=-1;
      write=(v,slot)=>{tex.bind(v,slot);if(slot!==assigned){gl.uniform1i(l,slot);assigned=slot;}};
    }else if(size===1){
      const upload=write;
      if(type===gl.FLOAT){
        let prev;
        write=v=>{
          const next=typeof v==='number'?v:v[0];
          if(typeof next!=='number'||!Object.is(prev,next)){gl.uniform1f(l,next);prev=next;}
        };
      }else if(type===gl.BOOL||type===gl.INT){
        let prev;
        write=v=>{if(typeof v==='object'||prev!==v){upload(v);prev=v;}};
      }else if(type===gl.FLOAT_VEC2||type===gl.FLOAT_VEC3||type===gl.FLOAT_VEC4){
        write=vectorWriter(gl,l,type);
      }else if(type===gl.FLOAT_MAT3||type===gl.FLOAT_MAT4){
        const snapshot=new Float64Array(type===gl.FLOAT_MAT3?9:16).fill(NaN);
        // Keep comparisons at source precision. Only the final WebGL call
        // needs float32, and each linked input can reuse its staging buffer.
        const staging=new Float32Array(snapshot.length);
        let changed=0;
        write=v=>{
          const values=v.elements??v,n=snapshot.length;
          // Neighbors often differ first in the translation column. A change
          // in the same slot proves a new upload is needed, never equality.
          if(snapshot[changed]===values[changed]){
            let j=0;
            while(j<n&&snapshot[j]===values[j])j++;
            if(j===n)return;
            changed=j;
          }
          if(Array.isArray(values)&&values.length===n){
            // Repack the full matrix since the preceding upload may have
            // used a typed view or changed multiple columns.
            // Both widths share nine fixed offsets. A mat4 has seven more.
            staging[0]=snapshot[0]=values[0]; staging[1]=snapshot[1]=values[1];
            staging[2]=snapshot[2]=values[2]; staging[3]=snapshot[3]=values[3];
            staging[4]=snapshot[4]=values[4]; staging[5]=snapshot[5]=values[5];
            staging[6]=snapshot[6]=values[6]; staging[7]=snapshot[7]=values[7];
            staging[8]=snapshot[8]=values[8];
            if(n===16){
              staging[9]=snapshot[9]=values[9]; staging[10]=snapshot[10]=values[10];
              staging[11]=snapshot[11]=values[11]; staging[12]=snapshot[12]=values[12];
              staging[13]=snapshot[13]=values[13]; staging[14]=snapshot[14]=values[14];
              staging[15]=snapshot[15]=values[15];
            }
            upload(staging);
          }else{
            snapshot.set(values);
            upload(v);
          }
        };
      }
    }
    const perFrame=/^(directionalLights\[|afLamps$|afEmission$|afCone$|afSpread$|afGround$|afSky$|afAmbient$|viewMatrix$|projectionMatrix$|afClipFromWorld$|cameraPosition$|afShadowClip$|afShadowSettings$|toneMappingExposure$|fog(?:Density|Color|Near|Far)$)/.test(name);
    output.push({name,write,perFrame,texture:type===gl.SAMPLER_2D||type===gl.SAMPLER_2D_SHADOW,
      single2D:type===gl.SAMPLER_2D&&size===1&&full===name});
  }
  return output;
}

function bindMaterial(gl,m,o,depth,state){
  const test=depth||m.depthTest,write=depth||m.depthWrite;
  if(state.test!==test){state.test=test;if(test)gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);}
  if(state.write!==write){state.write=write;gl.depthMask(write);}
  if(!depth&&state.color!==m.colorWrite){state.color=m.colorWrite;gl.colorMask(m.colorWrite,m.colorWrite,m.colorWrite,m.colorWrite);}
  const blend=depth||!(m.transparent||m.blending===AdditiveBlending)?0:(m.blending===AdditiveBlending?2:1)+(m.premultipliedAlpha?2:0);
  if(blend!==state.blend){
    state.blend=blend;
    if(blend){
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(m.premultipliedAlpha?gl.ONE:gl.SRC_ALPHA,m.blending===AdditiveBlending?gl.ONE:gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    }else gl.disable(gl.BLEND);
  }
  const side=depth?(m.shadowSide??m.side):m.side;
  if(side!==state.side){
    state.side=side;
    if(side===DoubleSide)gl.disable(gl.CULL_FACE);
    else {gl.enable(gl.CULL_FACE);gl.cullFace(side===BackSide?gl.FRONT:gl.BACK);}
  }
  // Even without culling, gl_FrontFacing controls the double-sided normal.
  // Reset a preceding mirrored draw's winding before shading either face.
  const flip=side!==DoubleSide&&o.matrixWorld.determinant()<0;
  if(state.flip!==flip){state.flip=flip;gl.frontFace(flip?gl.CW:gl.CCW);}
  if(state.offset!==m.polygonOffset){
    state.offset=m.polygonOffset;
    if(m.polygonOffset)gl.enable(gl.POLYGON_OFFSET_FILL);else gl.disable(gl.POLYGON_OFFSET_FILL);
  }
  if(m.polygonOffset && (state.offsetFactor!==m.polygonOffsetFactor || state.offsetUnits!==m.polygonOffsetUnits)){
    gl.polygonOffset(m.polygonOffsetFactor,m.polygonOffsetUnits);
    state.offsetFactor=m.polygonOffsetFactor;state.offsetUnits=m.polygonOffsetUnits;
  }
}

// A submission belongs to one context, linked variant and material. VAOs,
// targets and texture storage remain owned by their corresponding stores.
export function linkDrawFiber(renderer, program, inputs, custom, material, initial, depth, opaque = false) {
  const gl = renderer.getContext();
  const bind = linkProgramInputs(inputs, custom, material, initial, program);
  return (frame, object, mode, offset, count, indexType, instances, spans) => {
    const state = renderer.state;
    if (state.program !== program) {
      gl.useProgram(program.program);
      state.program = program;
    }
    bindMaterial(gl, material, object, depth, state);
    bind(frame.u, frame.token, program.slotIndexed === true ? object.transformBatch : undefined);
    // The same program, bound inputs and VAO produce identical clip-space
    // depths in both draws. LEQUAL retains the normal tie-breaking order.
    if (opaque && material.depthPrepass && mode === gl.TRIANGLES) {
      gl.colorMask(false, false, false, false);
      try {
        const stats = renderer.info.render;
        if (spans) {
          const {calls, triangles} = stats;
          renderer.stream.batch(mode, spans.starts, spans.counts, spans.length, indexType);
          stats.prepassCalls += stats.calls - calls;
          stats.prepassTriangles += stats.triangles - triangles;
        } else {
          renderer.stream.draw(mode, offset, count, indexType, instances);
          stats.prepassCalls++;
          stats.prepassTriangles += Math.floor(count / 3) * (instances ?? 1);
        }
      } finally {
        gl.colorMask(true, true, true, true);
      }
    }
    if (spans) renderer.stream.batch(mode, spans.starts, spans.counts, spans.length, indexType);
    else renderer.stream.draw(mode, offset, count, indexType, instances);
  };
}
