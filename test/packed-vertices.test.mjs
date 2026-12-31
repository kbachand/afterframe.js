import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BufferAttribute, BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute,
  InstancedMesh, Line, Mesh, Points, StaticDrawUsage} from '../src/engine/index.js';
import {createVertexStore} from '../src/engine/vertex_store.js';

function triangle() {
  // Nonzero view offsets, signed zero and values that lose precision in half floats.
  const floats=(...values)=>new BufferAttribute(Float32Array.of(99,...values,99).subarray(1,10),3);
  return new BufferGeometry().setIndex([2,0,1])
    .setAttribute('position',floats(-0,1/7,65537, 1.000001,0,2, 0,1,-1e-12))
    .setAttribute('normal',floats(0,0,1, 0,-1,0, .000001,.71,-.71));
}

function fixture() {
  const live=new Set(),vaos=new Set(),patches=[],defaults=[],info={memory:{geometries:0}};
  let array,vao;
  const slot=i=>vao.fields[i]??={divisor:0};
  const gl={
    ARRAY_BUFFER:1,ELEMENT_ARRAY_BUFFER:2,FLOAT:3,FLOAT_VEC3:4,FLOAT_MAT4:5,UNSIGNED_SHORT:6,
    UNSIGNED_BYTE:7,TRIANGLES:8,UNSIGNED_INT:9,POINTS:10,LINE_STRIP:11,LINES:12,STATIC_DRAW:StaticDrawUsage,
    getProgramParameter:program=>program.length,
    getActiveAttrib:(program,i)=>({name:program[i],size:1,type:program[i]==='instanceMatrix'?gl.FLOAT_MAT4:gl.FLOAT_VEC3}),
    getAttribLocation:(program,name)=>program.indexOf(name),
    createBuffer(){const handle={};live.add(handle);return handle;},
    deleteBuffer(handle){assert.ok(live.delete(handle),'double buffer release');},
    createVertexArray(){const v={fields:[]};vaos.add(v);return v;},
    deleteVertexArray(v){assert.ok(vaos.delete(v),'double VAO release');},
    bindVertexArray(v){assert.ok(vaos.has(v));vao=v;},
    bindBuffer(target,handle){
      if (handle) assert.ok(live.has(handle));
      if (target===gl.ARRAY_BUFFER) array=handle;
      else vao.index=handle;
    },
    bufferData(target,src,usage){
      const dest=target===gl.ARRAY_BUFFER?array:vao.index;
      dest.data=src.slice();dest.usage=usage;
    },
    bufferSubData(target,offset,src,start=0,count=src.length){
      assert.equal(target,gl.ARRAY_BUFFER);
      array.data.set(src.subarray(start,start+count),offset/src.BYTES_PER_ELEMENT);
      patches.push([array,offset,start,count]);
    },
    enableVertexAttribArray(i){slot(i).enabled=true;},
    disableVertexAttribArray(i){slot(i).enabled=false;},
    vertexAttribPointer(i,size,type,normalized,stride,offset){
      assert.ok(live.has(array));
      Object.assign(slot(i),{buffer:array,size,type,normalized,stride,offset});
    },
    vertexAttribDivisor(i,n){slot(i).divisor=n;},
    vertexAttrib4f(...args){defaults.push(args);}
  };
  const store=createVertexStore(gl,info);
  function bind(mesh,program) {
    const draw=store.bind(mesh,program);
    return {draw,vao,fields:vao.fields};
  }
  function close() {
    store.dispose();
    assert.deepEqual([info.memory.geometries,live.size,vaos.size],[0,0,0]);
  }
  return {gl,store,bind,live,close,patches,defaults};
}

test('a VAO reuses immutable draw parameters until the shape or primitive changes',()=>{
  const {gl,store,close}=fixture(),geometry=triangle(),mesh=new Mesh(geometry);
  const program=['position','normal'];
  const first=store.bind(mesh,program);
  assert.ok(Object.isFrozen(first));
  assert.throws(()=>{first.count=999;},TypeError);
  assert.equal(store.bind(mesh,program),first);
  assert.equal(store.bind(new Line(geometry),program).mode,gl.LINE_STRIP);
  assert.equal(store.bind(new Points(geometry),program).mode,gl.POINTS);
  const wire=store.bind(mesh,program,true);
  assert.equal(wire.mode,gl.LINES);
  assert.equal(wire.count,6);
  assert.equal(store.bind(mesh,program,true),wire);
  geometry.setIndex(Uint32Array.of(2,0,1));
  const wide=store.bind(mesh,program);
  assert.deepEqual(wide,{indexType:gl.UNSIGNED_INT,stride:4,count:3,mode:gl.TRIANGLES,instances:null});
  geometry.setIndex(Uint32Array.of(2,0,1,1,0,2));
  assert.equal(store.bind(mesh,program).count,6);
  assert.equal(wide.count,3);
  geometry.setIndex(null);
  assert.deepEqual(store.bind(mesh,program),{indexType:0,stride:1,count:3,mode:gl.TRIANGLES,instances:null});
  assert.deepEqual(first,{indexType:gl.UNSIGNED_SHORT,stride:2,count:3,mode:gl.TRIANGLES,instances:null});
  close();
});

test('reflected inputs still resolve per-object slots, geometry fallbacks and morph targets',()=>{
  const {bind,close}=fixture(),geometry=triangle(),a=new Mesh(geometry),b=new Mesh(geometry);
  const attr=n=>new BufferAttribute(new Float32Array(9).fill(n),3);
  geometry.setAttribute('afTransformSlot',attr(1)).setAttribute('instanceColor',attr(2));
  geometry.morphAttributes.position=[attr(3)];
  a.afTransformSlot=attr(4);
  a.instanceColor=attr(5);
  const program=['afTransformSlot','instanceColor','morphTarget0'];
  const values=mesh=>bind(mesh,program).fields.map(f=>f.buffer.data[0]);
  assert.deepEqual(values(a),[4,5,3]);
  geometry.morphAttributes.position[0]=attr(6);
  assert.deepEqual(values(b),[1,2,6]);
  assert.deepEqual(values(a),[4,5,6]);
  close();
});

test('indexed static positions and normals share one lossless vertex stream across VAOs',()=>{
  const {gl,store,bind,live,close}=fixture(),geometry=triangle(),mesh=new Mesh(geometry);
  const {position,normal}=geometry.attributes;
  const p=position.array,n=normal.array,program=['normal','position'];
  const {fields,vao,draw}=bind(mesh,program),packed=fields[0].buffer;
  assert.equal(fields[1].buffer,packed);
  assert.deepEqual(fields.map(f=>[f.size,f.type,f.normalized,f.stride,f.offset,f.divisor]),
    [[3,gl.FLOAT,false,24,12,0],[3,gl.FLOAT,false,24,0,0]]);
  assert.equal(packed.usage,StaticDrawUsage);
  const expected=new Float32Array(18);
  for(let i=0;i<3;i++){
    expected.set(p.subarray(i*3,i*3+3),i*6);
    expected.set(n.subarray(i*3,i*3+3),i*6+3);
  }
  assert.deepEqual(packed.data,expected);
  assert.equal(position.array,p);assert.equal(normal.array,n);
  assert.deepEqual(vao.index.data,Uint16Array.of(2,0,1));
  assert.equal(draw.count,3);
  assert.equal(bind(mesh,program).vao,vao);
  const next=bind(mesh,['position','normal']),depth=bind(mesh,['position']);
  assert.notEqual(next.vao,vao);
  assert.equal(next.fields[0].buffer,packed);
  assert.equal(depth.fields[0].buffer,packed);
  assert.equal(depth.fields[0].stride,24);
  assert.equal(next.vao.index,vao.index);
  assert.equal(store.uploads,2);
  const peer=new Mesh(triangle().setAttribute('position',position).setAttribute('normal',normal));
  assert.equal(bind(peer,program).fields[0].buffer,packed);
  geometry.dispose();
  assert.ok(live.has(packed));
  peer.geometry.dispose();
  assert.equal(live.size,0);
  close();
});

function dynamicTriangle() {
  const g=triangle(), view=new Float32Array(21).fill(-1);
  const {position,normal}=g.attributes;
  view.set(position.array,1);
  view.set(normal.array,10);
  position.array=view.subarray(1,10);
  normal.array=view.subarray(10,19);
  for (const a of [position,normal]) a.setUsage(DynamicDrawUsage);
  g.streamPositionNormal=true;
  return g;
}

test('adjacent dynamic planes share one exact upload across depth and color draws',()=>{
  const {store,bind,patches,close}=fixture(),g=dynamicTriangle(),mesh=new Mesh(g);
  const {position:p,normal:n}=g.attributes;
  const depth=['position'],color=['normal','position'];
  const stream=bind(mesh,depth).fields[0].buffer;
  const {fields}=bind(mesh,color);
  assert.equal(stream.usage,DynamicDrawUsage);
  assert.equal(fields[0].buffer,stream);
  assert.equal(fields[1].buffer,stream);
  assert.deepEqual(fields.map(f=>[f.stride,f.offset]),[[0,36],[0,0]]);
  assert.equal(store.uploads,2);
  for(let i=0;i<3;i++){
    p.setX(0,i+8);n.setY(1,i*.12);
    p.needsUpdate=true;n.needsUpdate=true;
    bind(mesh,color);
    bind(mesh,depth);
    assert.deepEqual([...stream.data],[...p.array,...n.array]);
    assert.equal(store.uploads,3+i);
    assert.deepEqual(patches[i],[stream,0,0,18]);
  }
  const oldX=p.array[0];
  p.setX(0,14);n.setY(0,55);n.needsUpdate=true;
  bind(mesh,color);
  assert.equal(stream.data[0],oldX);
  assert.deepEqual(patches.at(-1),[stream,36,0,9]);
  n.setY(0,77);n.setY(1,.25);n.addUpdateRange(4,1);
  p.needsUpdate=true;n.needsUpdate=true;
  bind(mesh,depth);bind(mesh,color);
  assert.deepEqual(patches.slice(-2),[[stream,0,0,9],[stream,52,4,1]]);
  assert.equal(stream.data[0],14);
  assert.equal(stream.data[10],55);
  assert.equal(stream.data[13],.25);
  assert.equal(n.updateRanges.length,0);
  close();
});

test('dynamic streams split on replacement and custom uploads, with independent VAO lifetimes',()=>{
  for (const change of ['array','attribute','callback','usage','opt-out','normalized']){
    const {bind,live,close}=fixture(),g=dynamicTriangle(),mesh=new Mesh(g);
    const color=['position','normal'],depth=['position'];
    const {normal}=g.attributes;
    const stream=bind(mesh,color).fields[1].buffer;
    bind(mesh,depth);
    let called=0;
    if(change==='array')normal.array=normal.array.slice();
    if(change==='attribute')g.setAttribute('normal',normal.clone());
    if(change==='callback')normal.onUpload(()=>called++);
    if(change==='usage')normal.setUsage(StaticDrawUsage);
    if(change==='opt-out')g.streamPositionNormal=false;
    if(change==='normalized')normal.normalized=true;
    const {fields}=bind(mesh,color);
    assert.notEqual(fields[0].buffer,fields[1].buffer,change);
    assert.deepEqual(fields[1].buffer.data,g.attributes.normal.array);
    assert.equal(called,change==='callback'?1:0);
    assert.ok(live.has(stream));
    bind(mesh,depth);
    assert.ok(!live.has(stream));
    close();
  }
});

test('the first edit splits a packed pair, then small patches upload once across programs',()=>{
  const {bind,live,patches,close}=fixture(),geometry=triangle(),mesh=new Mesh(geometry);
  const {position,normal}=geometry.attributes;
  const a=['position','normal'],b=['position','normal'];
  const packed=bind(mesh,a).fields[0].buffer;
  bind(mesh,b);
  normal.setY(1,.25);normal.addUpdateRange(4,1);normal.needsUpdate=true;
  const {fields:[p,n]}=bind(mesh,a);
  assert.notEqual(p.buffer,n.buffer);
  assert.deepEqual([p.stride,n.stride],[0,0]);
  assert.deepEqual(p.buffer.data,position.array);
  assert.deepEqual(n.buffer.data,normal.array);
  assert.deepEqual(normal.updateRanges,[]);
  assert.ok(live.has(packed));
  assert.equal(bind(mesh,b).fields[1].buffer,n.buffer);
  assert.ok(!live.has(packed));
  normal.setZ(2,-.375);normal.addUpdateRange(8,1);normal.needsUpdate=true;
  bind(mesh,b);bind(mesh,a);
  assert.deepEqual(patches,[[n.buffer,32,8,1]]);
  assert.deepEqual(n.buffer.data,normal.array);
  close();
});

test('replacing either typed view invalidates every VAO even without a version bump',()=>{
  for(const key of ['position','normal']){
    const {bind,live,close}=fixture(),mesh=new Mesh(triangle());
    const a=['position','normal'],b=['normal','position'];
    const packed=bind(mesh,a).fields[0].buffer;
    bind(mesh,b);
    const attribute=mesh.geometry.attributes[key];
    attribute.array=attribute.array.slice();
    attribute.array[0]=.375;
    for(const program of [a,b]) {
      const field=bind(mesh,program).fields[program.indexOf(key)];
      assert.notEqual(field.buffer,packed);
      assert.deepEqual(field.buffer.data,attribute.array);
    }
    assert.ok(!live.has(packed));
    close();
  }
});

test('mutable, incompatible, nonindexed and callback-backed streams keep independent uploads',()=>{
  let calls=0;
  for(const edit of [
    g=>g.setIndex(null),
    g=>g.attributes.position.setUsage(DynamicDrawUsage),
    g=>g.attributes.normal.onUpload(()=>calls++),
    g=>g.attributes.normal.addUpdateRange(1,1),
    g=>g.attributes.normal.needsUpdate=true,
    g=>g.setAttribute('normal',new BufferAttribute(new Uint8Array(9),3,true)),
    g=>g.setAttribute('normal',new BufferAttribute(new Float32Array(12),3)),
    g=>g.setAttribute('position',new BufferAttribute(new Float32Array(6),2))
  ]){
    const {bind,close}=fixture(),geometry=triangle();
    edit(geometry);
    const {fields:[p,n]}=bind(new Mesh(geometry),['position','normal']);
    assert.notEqual(p.buffer,n.buffer);
    assert.deepEqual([p.stride,n.stride],[0,0]);
    assert.deepEqual(p.buffer.data,geometry.attributes.position.array);
    assert.deepEqual(n.buffer.data,geometry.attributes.normal.array);
    close();
  }
  assert.equal(calls,1);
});

test('removing the normal switches to the generic normal and leaves position valid',()=>{
  const {bind,defaults,live,close}=fixture(),mesh=new Mesh(triangle()),program=['position','normal'];
  const packed=bind(mesh,program).fields[0].buffer;
  mesh.geometry.deleteAttribute('normal');
  const {fields:[p,n]}=bind(mesh,program);
  assert.equal(n.enabled,false);
  assert.deepEqual(defaults,[[1,0,0,1,1]]);
  assert.equal(p.stride,0);
  assert.deepEqual(p.buffer.data,mesh.geometry.attributes.position.array);
  assert.ok(!live.has(packed));
  close();
});

test('a depth-only first draw uploads only positions and a missing normal stays optional',()=>{
  const {bind,defaults,store,close}=fixture(),mesh=new Mesh(triangle());
  const depth=bind(mesh,['position']);
  assert.equal(store.uploads,2);
  assert.equal(depth.fields[0].stride,0);
  mesh.geometry.deleteAttribute('normal');
  const regular=bind(mesh,['normal','position']);
  assert.deepEqual(defaults,[[0,0,0,1,1]]);
  assert.equal(regular.fields[1].buffer,depth.fields[0].buffer);
  assert.equal(store.uploads,2);
  close();
});

test('retained layouts revalidate packed slots, direct streams and custom fields across programs',()=>{
  const {bind,gl,store,live,close}=fixture(),geometry=triangle(),mesh=new Mesh(geometry);
  const attr=n=>new BufferAttribute(new Float32Array(9).fill(n),3);
  for(const [k,v] of [['uv',1],['color',2],['afTransformSlot',3],['customOffset',4]]) geometry.setAttribute(k,attr(v));
  const program=['uv','afTransformSlot','normal','color','position','customOffset'];
  const secondary=['color','position'];
  const {fields,vao,draw}=bind(mesh,program),pair=fields[2].buffer;
  assert.equal(fields[4].buffer,pair);
  assert.equal(bind(mesh,secondary).fields[1].buffer,pair);
  const uploads=store.uploads;
  for(let i=0;i<5;i++){
    assert.equal(bind(mesh,program).draw,draw);
    assert.equal(bind(mesh,secondary).fields[1].buffer,pair);
  }
  assert.equal(store.uploads,uploads);
  geometry.setAttribute('uv',attr(5));
  mesh.afTransformSlot=attr(6);
  geometry.attributes.color.array=attr(7).array;
  geometry.setAttribute('customOffset',attr(8));
  geometry.index.setUsage(DynamicDrawUsage);
  bind(mesh,secondary);
  const next=bind(mesh,program);
  assert.equal(next.vao,vao);
  assert.equal(vao.index.usage,DynamicDrawUsage);
  assert.deepEqual([0,1,3,5].map(i=>next.fields[i].buffer.data[0]),[5,6,7,8]);
  geometry.attributes.normal.setUsage(DynamicDrawUsage);
  assert.equal(bind(mesh,program).fields[2].buffer.usage,DynamicDrawUsage);
  assert.ok(live.has(pair),'secondary VAO still owns its packed slot');
  assert.equal(bind(mesh,secondary).fields[1].stride,0);
  assert.ok(!live.has(pair));
  geometry.index.array=Uint32Array.of(1,0,2);
  assert.equal(bind(mesh,program).draw.indexType,gl.UNSIGNED_INT);
  assert.equal(bind(mesh,secondary).draw.indexType,gl.UNSIGNED_INT);
  assert.deepEqual(vao.index.data,geometry.index.array);
  close();
});

test('two meshes sharing only positions retain their own normal data',()=>{
  const {bind,live,close}=fixture(),a=new Mesh(triangle()),b=new Mesh(triangle());
  const program=['position','normal'];
  b.geometry.setAttribute('position',a.geometry.attributes.position);
  b.geometry.attributes.normal.setXYZ(0,1,0,0);
  const packed=bind(a,program).fields[0].buffer;
  const separate=bind(b,program).fields[1].buffer;
  assert.deepEqual(separate.data,b.geometry.attributes.normal.array);
  assert.notEqual(separate,packed);
  b.geometry.dispose();
  assert.ok(!live.has(separate));
  assert.equal(bind(a,program).fields[1].buffer,packed);
  close();
});

test('instanced attributes constrain the count, then packed slots clear old divisors',()=>{
  const {bind,live,close}=fixture(),mesh=new InstancedMesh(triangle(),undefined,8);
  const program=['position','normal','instanceMatrix'];
  mesh.geometry.setAttribute('normal',new InstancedBufferAttribute(new Float32Array(9),3,false,2));
  const before=bind(mesh,program);
  assert.equal(before.draw.instances,6);
  assert.equal(before.fields[1].divisor,2);
  const {position,normal}=triangle().attributes;
  mesh.geometry.setAttribute('position',position).setAttribute('normal',normal);
  const {draw,fields}=bind(mesh,program);
  assert.equal(draw.instances,8);
  assert.equal(before.draw.instances,6);
  assert.equal(bind(mesh,program).draw,draw);
  mesh.count=4;
  assert.equal(bind(mesh,program).draw.instances,4);
  assert.equal(draw.instances,8);
  assert.equal(fields[0].buffer,fields[1].buffer);
  assert.deepEqual(fields.map(f=>f.divisor),[0,0,1,1,1,1]);
  assert.notEqual(fields[0].buffer,fields[2].buffer);
  assert.deepEqual(fields.slice(2).map(f=>[f.stride,f.offset]),[[64,0],[64,16],[64,32],[64,48]]);
  mesh.dispose();
  assert.equal(live.size,0);
  close();
});
