import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGPUCompute } from '../src/webgpu.mjs';

function fakeGPU({ messages = [], adapterError, pipelineCreation } = {}) {
  const commands = [];
  let lose;
  let requests = 0;
  let destroys = 0;
  const device = {
    limits: { maxComputeWorkgroupsPerDimension: 64 },
    lost: new Promise(resolve => { lose = resolve; }),
    destroy() { destroys++; lose({ reason: 'destroyed' }); },
    pushErrorScope: scope => commands.push(['push', scope]),
    popErrorScope: async () => { commands.push(['pop']); return null; },
    createShaderModule({ code }) {
      commands.push(['shader', code]);
      return { getCompilationInfo: async () => ({ messages }) };
    },
    createComputePipelineAsync(descriptor) {
      commands.push(['pipeline', descriptor.compute.entryPoint]);
      if (pipelineCreation) return pipelineCreation();
      return Promise.resolve({ getBindGroupLayout: index => ({ index }) });
    },
    createBuffer(descriptor) {
      return { ...descriptor, destroy: () => commands.push(['destroy', descriptor.label]) };
    },
    createBindGroup(descriptor) { return descriptor; },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return {
            setPipeline: pipeline => commands.push(['setPipeline', pipeline]),
            setBindGroup: (index, group) => commands.push(['setBindGroup', index, group]),
            dispatchWorkgroups: (...sizes) => commands.push(['dispatch', ...sizes]),
            end: () => commands.push(['end'])
          };
        },
        finish: () => ({ complete: true })
      };
    },
    queue: { submit: commandsIn => commands.push(['submit', commandsIn]) }
  };
  return {
    device, commands, lose,
    get requests() { return requests; },
    get destroys() { return destroys; },
    gpu: {
      async requestAdapter() {
        requests++;
        if (adapterError) throw adapterError;
        return { info: { vendor: 'test vendor' }, requestDevice: async () => device };
      }
    }
  };
}

test('reports unavailable and initialization failures without a device', async () => {
  const states = [];
  const unavailable = await createWebGPUCompute({
    gpu: { requestAdapter: async () => null }, onState: state => states.push(state)
  });
  assert.equal(unavailable.state, 'unavailable');
  assert.equal(unavailable.device, undefined);
  assert.throws(() => unavailable.createBuffer({}), /unavailable/);
  unavailable.dispose();
  const failure = new Error('Adapter failed');
  const { gpu } = fakeGPU({ adapterError: failure });
  const errors = [];
  const unavailableDevice = await createWebGPUCompute({ gpu, onState: (state, error) => errors.push([state, error]) });
  assert.deepEqual(states, ['unavailable', 'disposed']);
  assert.equal(unavailableDevice.state, 'error');
  assert.deepEqual(errors, [['error', failure]]);
});

test('compiles, encodes into a shared encoder, and optionally submits a compute pass', async () => {
  const browser = fakeGPU();
  const compute = await createWebGPUCompute({ gpu: browser.gpu });
  const kernel = await compute.createKernel({ code: 'compute source', entryPoint: 'advance' });
  const group = compute.createBindGroup(kernel, []);
  const encoder = compute.device.createCommandEncoder();
  compute.encode(encoder, kernel, group, [4, 2]);
  assert.deepEqual(browser.commands.slice(-4), [['setPipeline', kernel], ['setBindGroup', 0, group], ['dispatch', 4, 2, 1], ['end']]);
  assert.throws(() => compute.encode(encoder, {}, group, [1]), /must belong/);
  assert.throws(() => compute.encode(encoder, kernel, group, [65]), RangeError);
  assert.throws(() => compute.encode(encoder, kernel, group, [4, undefined, 0]), RangeError);
  compute.dispatch(kernel, null, [2]);
  assert.deepEqual(browser.commands.slice(-3), [['dispatch', 2, 1, 1], ['end'], ['submit', [{ complete: true }]]]);
  assert.equal(browser.requests, 1);
  assert.equal(compute.adapterInfo.vendor, 'test vendor');
  compute.dispose();
});

test('reports WGSL line diagnostics and does not create an invalid pipeline', async () => {
  const browser = fakeGPU({ messages: [{ type: 'error', lineNum: 3, linePos: 7, message: 'bad expression' }] });
  const compute = await createWebGPUCompute({ gpu: browser.gpu });
  await assert.rejects(compute.createKernel({ code: 'bad source' }), /3:7 bad expression/);
  assert.deepEqual(browser.commands, [['push', 'validation'], ['shader', 'bad source'], ['pop']]);
  assert.equal(compute.state, 'ready');
  compute.dispose();
});

test('releases buffers once and marks unsolicited device loss', async () => {
  const browser = fakeGPU();
  const states = [];
  const compute = await createWebGPUCompute({ gpu: browser.gpu, onState: state => states.push(state) });
  const old = compute.createBuffer({ label: 'old' });
  compute.createBuffer({ label: 'new' });
  assert.equal(compute.releaseBuffer(old), true);
  assert.equal(compute.releaseBuffer(old), false);
  browser.lose({ reason: 'unknown' });
  await Promise.resolve();
  assert.equal(compute.device, undefined);
  assert.throws(() => compute.createBuffer({}), /lost/);
  compute.dispose();
  compute.dispose();
  assert.deepEqual(states, ['ready', 'lost', 'disposed']);
  assert.deepEqual(browser.commands, [['destroy', 'old'], ['destroy', 'new']]);
  assert.equal(browser.destroys, 1);
});

test('a kernel fulfilled after disposal never returns a stale pipeline', async () => {
  let finish;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  const browser = fakeGPU({ pipelineCreation: () => new Promise(resolve => { finish = resolve; started(); }) });
  const compute = await createWebGPUCompute({ gpu: browser.gpu });
  const kernel = compute.createKernel({ code: 'slow shader' });
  await start;
  compute.dispose();
  finish({});
  await assert.rejects(kernel, /disposed/);
});
