import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTimeline} from '../src/animation.mjs';
import {createFiber, Matrix4, MeshStandardMaterial} from '../src/engine/index.js';
import {linkDrawFiber, linkProgramInputs, reflectGPUInputs} from '../src/engine/fiber.js';

const ramp = [{at:0,value:0,ease:'linear'},{at:1000,value:1,ease:'linear'}];
const timeline = loadTimeline({scene:'rotor',version:2,duration_ms:1000,tracks:{turn:ramp},
  fibers:[{track:'turn',slot:'spin'},{track:'turn',slot:'light'}]});

test('a timeline connects one signal to distinct cells, writing only when needed', () => {
  let writes=0, value=0;
  const spin={get value(){return value;},set value(v){writes++;value=v;}},light={value:0};
  const fiber=createFiber(timeline,{spin,light});
  const out={};
  assert.equal(fiber.sample(500,out),out);
  assert.equal(out.turn,.5);
  assert.equal(spin.value,.5);
  assert.equal(light.value,.5);
  light.value=0;
  fiber.sample(500); // cannot skip a restored slot on a repeated time
  assert.equal(writes,1);
  assert.equal(light.value,.5);
  fiber.sample(1000);
  assert.equal(writes,2);
  assert.equal(light.value,1);
  fiber.dispose();
  fiber.dispose();
  assert.throws(()=>fiber.sample(0),/disconnected/);
});

test('missing, aliased, inherited and non-numeric inputs are rejected before sampling', () => {
  const light={value:2};
  assert.throws(()=>createFiber(timeline,{light}),/Unbound/);
  assert.throws(()=>createFiber(timeline,{light,spin:light}),/distinct/);
  assert.throws(()=>createFiber(timeline,Object.create({light,spin:{value:0}})),/Unbound/);
  assert.throws(()=>createFiber(timeline,{light,spin:{value:NaN}}),/scalar/);
  assert.equal(light.value,2);
});

test('linked draws share frame inputs, respect overrides and rebind mutable material and texture sources',()=>{
  const events=[];
  const input=(name,perFrame=false,texture=false)=>({name,perFrame,texture,
    write:(v,unit)=>events.push([name,v,unit])});
  const layout=[input('view',true),input('matrix'),input('roughness'),input('map',false,true),
    input('overlay',false,true),input('offset')];
  const mat={roughness:.6,map:1},values={view:2,matrix:3};
  const custom={offset:{value:4},overlay:{value:5}};
  const normal=linkProgramInputs(layout,custom,mat,values);
  const special=linkProgramInputs(layout,{...custom,view:{value:7}},mat,values);
  const pass={};
  normal(values,pass);
  mat.roughness=.4;mat.map=6;custom.offset={value:9};
  normal(values,pass);
  special(values,pass);
  normal(values,pass);
  normal({...values,view:8},{});
  const series=name=>events.filter(e=>e[0]===name).map(e=>e[1]);
  assert.deepEqual(series('view'),[2,7,2,8]);
  assert.deepEqual(series('offset'),[4,9,4,9,9]);
  assert.deepEqual(series('map'),[1,6,6,6,6]);
  assert.deepEqual(series('roughness'),[.6,.4,.4,.4,.4]);
  assert(events.filter(e=>e[0]==='map').every(e=>e[2]===0));
  assert(events.filter(e=>e[0]==='overlay').every(e=>e[2]===1));
});

test('model-only shaders read live inputs across pass reuse, callbacks and material changes', () => {
  const seen = [], program = {}, token = {}, batch = {}, custom = {tint:{value:1}};
  const input = (name, perFrame=false) => ({name, perFrame, write(v, b) {
    seen.push([name,v,b]);
    if (name === 'modelMatrix' && v === 4) custom.tint = {value:7};
  }});
  const camera = input('viewMatrix',true), model = input('modelMatrix'), tint = input('tint');
  const values = {viewMatrix:2, modelMatrix:3};
  const bind = linkProgramInputs([camera,model,tint],custom,{tint:11},values,program);
  const sibling = linkProgramInputs([camera,model,tint],{tint:{value:5}},{},values,program);
  const override = linkProgramInputs([camera,model,tint],{viewMatrix:{value:8},tint:{value:6}},{},values,program);
  bind(values,token,batch);
  sibling(values,token);
  values.modelMatrix = 4;
  bind(values,token);
  values.modelMatrix = null;
  override(values,token);
  custom.tint.value = 0;
  bind(values,token);
  delete custom.tint;
  values.tint = 9;
  bind(values,token);
  delete values.tint;
  bind(values,token);
  assert.deepEqual(seen,[
    ['viewMatrix',2,undefined],['modelMatrix',3,batch],['tint',1,undefined],
    ['modelMatrix',3,undefined],['tint',5,undefined],
    ['modelMatrix',4,undefined],['tint',7,undefined],
    ['viewMatrix',8,undefined],['tint',6,undefined],
    ['viewMatrix',2,undefined],['tint',0,undefined],
    ['tint',9,undefined],['tint',11,undefined]
  ]);
  seen.length = 0;
  const bare = linkProgramInputs([model],{}, {},values);
  bare({modelMatrix:12});
  assert.deepEqual(seen,[['modelMatrix',12,undefined]]);
});

test('a complete linked pass skips field checks and survives overrides, nested draws and interrupted passes', () => {
  let checks = 0;
  const uploaded = {}, program = {}, values = {viewMatrix:1, afLamps:2, afShadowClip:3, modelMatrix:4};
  const layout = Object.keys(values).map(name => {
    let prior;
    return {name, perFrame:name !== 'modelMatrix',
      get token(){ checks++; return prior; }, set token(value){ prior = value; },
      write(value){
        if (value === -1) throw Error('interrupted');
        uploaded[name] = value;
      }};
  });
  const bind = custom => linkProgramInputs(layout,custom,{},values,program);
  const main = bind({}), sibling = bind({}), override = bind({afLamps:{value:99}});
  const token = {};
  main(values,token);
  checks = 0;
  values.modelMatrix++;
  sibling(values,token);
  assert.deepEqual(uploaded,values);
  assert.equal(checks,0);
  override(values,token);
  assert.equal(uploaded.afLamps,99);
  main(values,token);
  assert.deepEqual(uploaded,values);
  const nested = {...values,viewMatrix:5,afLamps:6,afShadowClip:7};
  sibling(nested,{});
  assert.deepEqual(uploaded,nested);
  main(values,token);
  assert.deepEqual(uploaded,values);
  assert.throws(()=>sibling({...nested,afShadowClip:-1},{}),/interrupted/);
  main(values,token);
  assert.deepEqual(uploaded,values);
  // Reused pass storage can receive a missing field later, even within one pass.
  const next = {};
  Object.assign(values,nested,{afShadowClip:null});
  main(values,next);
  assert.equal(uploaded.afLamps,6);
  values.afShadowClip = 8;
  sibling(values,next);
  assert.deepEqual(uploaded,values);
});

test('polygon offset follows material edits, depth draws and context state resets', () => {
  const offsets = [], gl = {enable(){},disable(){},depthMask(){},colorMask(){},cullFace(){},
    useProgram(){},frontFace(){},polygonOffset(factor,units){ offsets.push([factor,units]); }};
  const renderer = {getContext:()=>gl, state:{}, stream:{draw(){}}};
  const object = {matrixWorld:new Matrix4()}, frame = {u:{},token:{}};
  const material = new MeshStandardMaterial({polygonOffset:true,polygonOffsetFactor:2,polygonOffsetUnits:1});
  const link = depth => linkDrawFiber(renderer,{program:{}},[],{},material,frame.u,depth);
  const main = link(false), shadow = link(true);
  main(frame,object);
  main(frame,object);
  material.polygonOffsetFactor = -1;
  shadow(frame,object);
  material.polygonOffset = false;
  main(frame,object);
  material.polygonOffset = true;
  material.polygonOffsetUnits = 4;
  main(frame,object);
  renderer.state = {};
  main(frame,object);
  assert.deepEqual(offsets,[[2,1],[-1,1],[-1,4],[-1,4]]);
});

test('single float and vector inputs switch representations, preserve signed zero and skip exact repeats', () => {
  const calls = [];
  const scalar = (name, ...values) => calls.push([name, ...values]);
  const packed = (name, values) => calls.push([name, ...values]);
  const gl = {
    FLOAT:1, FLOAT_VEC2:2, FLOAT_VEC3:3, FLOAT_VEC4:4,
    getProgramParameter:()=>4, getUniformLocation:(_,name)=>name,
    getActiveUniform:(_,i)=>({type:i+1, size:1, name:'u'+(i+1)}),
    uniform1f:scalar, uniform2f:scalar, uniform3f:scalar, uniform4f:scalar,
    uniform2fv:packed, uniform3fv:packed, uniform4fv:packed
  };
  const inputs = reflectGPUInputs(gl, {});
  for (const [i,{name,write}] of inputs.entries()) {
    calls.length = 0;
    const data = new Float32Array(i+1), axes = 'xyzw';
    const named = Object.fromEntries([...axes.slice(0,i+1)].map(axis=>[axis,0]));
    write(data);
    write(i ? named : 0);
    data[i] = -0;
    write(data);
    write(Array.from(data));
    named[axes[i]] = .25;
    write(i ? named : .25);
    data[i] = .25;
    write(data);
    assert.deepEqual(calls, [0,-0,.25].map(x=>[name,...Array(i).fill(0),x]));
  }
  calls.length = 0;
  const tint = {r:1,g:2,b:3};
  const {write} = inputs[2];
  write(tint);
  write({x:1,y:2,z:3});
  tint.g += 1e-12;
  write(tint);
  write(new Float32Array([1,2,3]));
  assert.deepEqual(calls, [['u3',1,2,3], ['u3',1,2+1e-12,3], ['u3',1,2,3]]);
});

function matrixFixture(size = 1) {
  const calls = [];
  const record = (location, transpose, data) => {
    calls.push({ location, transpose, data, values: Array.from(data) });
  };
  const gl = {
    FLOAT_MAT3: 0x8b5b, FLOAT_MAT4: 0x8b5c, ACTIVE_UNIFORMS: 0x8b86,
    getProgramParameter: () => 2,
    getActiveUniform: (_, i) => ({
      name: (i ? 'transform' : 'basis') + (size > 1 ? '[0]' : ''),
      type: i ? gl.FLOAT_MAT4 : gl.FLOAT_MAT3, size
    }),
    getUniformLocation: (_, name) => name,
    uniformMatrix3fv: record, uniformMatrix4fv: record
  };
  return { calls, inputs: reflectGPUInputs(gl, {}, {}) };
}

test('matrix change hints never hide earlier, later or simultaneous changes', () => {
  const {calls,inputs} = matrixFixture();
  for (const [i,length] of [9,16].entries()) {
    const {write} = inputs[i], data = new Array(length).fill(0);
    for (const slots of [[0],[length-4],[length-4],[length-1],[0],[0,3,length-1]]) {
      for (const slot of slots) data[slot]++;
      const before = calls.length;
      write(data);
      write(data);
      assert.equal(calls.length,before+1);
      assert.deepEqual(calls.at(-1).values,data);
    }
  }
});

test('ordinary matrices reuse typed upload storage and compare the original double precision components', () => {
  const { calls, inputs } = matrixFixture();
  for (const [i, length] of [9, 16].entries()) {
    calls.length = 0;
    const values = Array.from({length}, (_, j) => (j + 1) / 7);
    const matrix = { elements: values };
    const { write } = inputs[i];
    write(matrix);
    write(values);
    write({ elements: values.slice() });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].location, i ? 'transform' : 'basis');
    assert.equal(calls[0].transpose, false);
    assert(calls[0].data instanceof Float32Array);
    assert.deepEqual(calls[0].values, values.map(Math.fround));
    // A small edit can be distinct at input precision but round to the same GPU value.
    values[length - 1] += 1e-12;
    write(matrix);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].values, calls[1].values);
    values[0] = -3.25;
    write(values);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].data, calls[0].data);
    assert.equal(calls[2].values[0], -3.25);
    const typed = Float32Array.from(values);
    typed[0] = 6;
    write({ elements: typed });
    write(typed);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].data, typed);
    typed[0] = 9;
    write(typed);
    assert.equal(calls[4].values[0], 9);
  }
});

test('matrix arrays retain the full caller-owned stream and malformed single inputs are never padded', () => {
  const many = matrixFixture(3);
  const single = matrixFixture();
  for (const [i, length] of [9, 16].entries()) {
    const stream = new Float32Array(length * 3);
    many.inputs[i].write(stream);
    stream[stream.length - 1] = 7;
    many.inputs[i].write(stream);
    assert.equal(many.calls.at(-1).data, stream);
    assert.equal(many.calls.at(-1).values.length, length * 3);
    assert.equal(many.calls.at(-1).values.at(-1), 7);
    const short = [1, 2, 3];
    single.inputs[i].write(short);
    assert.equal(single.calls.at(-1).data, short);
    assert.throws(() => single.inputs[i].write(new Array(length + 1).fill(0)), RangeError);
  }
});

test('direct timeline cells preserve signed zero transitions at source and float32 precision', () => {
  let writes = 0, value = 0;
  const scalar = {get value(){ return value; }, set value(v){ writes++; value = v; }};
  const vector = {value: new Float32Array(2)};
  const link = createFiber({
    trackNames: ['x','y'],
    fibers: [{slot:'scalar',track:'x'},{slot:'vector',tracks:['x','y']}],
    sample(x, out) { out.x = x; out.y = -x; return out; }
  }, {scalar, vector});
  for (const x of [0, -0, -0, 0, -Number.MIN_VALUE, Number.MIN_VALUE]) {
    link.sample(x);
    assert.equal(scalar.value, x);
    assert.deepEqual(vector.value, Float32Array.of(x, -x));
  }
  assert.equal(writes, 4);
  link.dispose();
});
