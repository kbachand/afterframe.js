import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTimeline} from '../src/animation.mjs';
import {createFiber} from '../src/engine/index.js';
import {linkProgramInputs, reflectGPUInputs} from '../src/engine/fiber.js';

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
