import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTimeline} from '../src/animation.mjs';
import {createFiber} from '../src/engine/index.js';
import {linkProgramInputs} from '../src/engine/fiber.js';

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
