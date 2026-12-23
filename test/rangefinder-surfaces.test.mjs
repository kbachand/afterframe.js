import test from 'node:test';
import assert from 'node:assert/strict';
import {LinearMipmapLinearFilter,RepeatWrapping} from '../src/engine/index.js';
import {surfaceMap,covering,brushedAlloy} from '../examples/rangefinder/surfaces.mjs';

test('the grip, film door and top plate share one repeatable linear texture',()=>{
  const map=surfaceMap();
  const {data,width,height}=map.image;
  assert.equal(width,256);
  assert.equal(height,256);
  assert.equal(data.byteLength,4*width*height);
  assert.deepEqual(data,surfaceMap().image.data);
  assert.equal(map.colorSpace,'');
  assert.equal(map.wrapS,RepeatWrapping);
  assert.equal(map.wrapT,RepeatWrapping);
  assert.equal(map.generateMipmaps,true);
  assert.equal(map.minFilter,LinearMipmapLinearFilter);

  const shell=covering(map,0xdd5116),door=covering(map,0x242729),plate=brushedAlloy(map);
  const original=door.color.clone(),version=map.version;
  shell.color.set(0x116b79);
  for(const part of [shell,door,plate])assert.equal(part.map,map);
  assert.deepEqual(door.color,original);
  assert.equal(map.version,version);
});
