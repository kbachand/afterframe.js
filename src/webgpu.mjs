async function compileModule(device, code, label) {
  let module;
  let validation;
  device.pushErrorScope('validation');
  try {
    module = device.createShaderModule({ code, label });
  } finally {
    // Pop on this turn so simultaneous kernel builds cannot cross scopes.
    validation = device.popErrorScope();
  }
  const [info, error] = await Promise.all([module.getCompilationInfo(), validation]);
  const diagnostics = info.messages.filter(message => message.type === 'error');
  if (diagnostics.length) {
    const report = diagnostics.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n');
    throw new Error(`WGSL compilation failed\n${report}`);
  }
  if (error) throw new Error(`WGSL module validation failed\n${error.message}`);
  return module;
}

// This session owns its device and its scoped buffers. The caller can encode
// render passes on that same device and keep compute results on the GPU.
export async function createWebGPUCompute({
  gpu = globalThis.navigator?.gpu, adapterOptions, deviceDescriptor, onState
} = {}) {
  const buffers = new Set();
  const kernels = new WeakSet();
  let state = 'unavailable';
  let device;
  let adapter;
  let setupError;

  function releaseBuffers() {
    for (const buffer of buffers) buffer.destroy();
    buffers.clear();
  }

  function requireReady() {
    if (state !== 'ready') throw new Error(`WebGPU compute is ${state}`);
  }

  function requireKernel(kernel) {
    requireReady();
    if (!kernels.has(kernel)) throw new TypeError('Kernel must belong to this WebGPU compute session');
  }

  try {
    adapter = await gpu?.requestAdapter(adapterOptions);
    if (adapter) device = await adapter.requestDevice(deviceDescriptor);
  } catch (error) {
    setupError = error;
  }

  if (device) {
    state = 'ready';
    device.lost.then(info => {
      if (state === 'disposed') return;
      state = 'lost';
      releaseBuffers();
      onState?.('lost', info);
    });
  } else if (setupError) {
    state = 'error';
  }
  onState?.(state, setupError);

  function encode(encoder, kernel, bindGroup, workgroups) {
    requireKernel(kernel);
    if (!Array.isArray(workgroups) || workgroups.length < 1 || workgroups.length > 3) {
      throw new RangeError('A dispatch requires one to three workgroup dimensions');
    }
    const [x, y = 1, z = 1] = workgroups;
    const limit = device.limits.maxComputeWorkgroupsPerDimension;
    if (!validWorkgroup(x, limit) || !validWorkgroup(y, limit) || !validWorkgroup(z, limit)) {
      throw new RangeError(`Each workgroup dimension must be an integer between 1 and ${limit}`);
    }
    const pass = encoder.beginComputePass();
    try {
      pass.setPipeline(kernel);
      if (bindGroup) pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(x, y, z);
    } finally {
      pass.end();
    }
  }

  return {
    get state() { return state; },
    get device() { return state === 'ready' ? device : undefined; },
    get adapterInfo() { return adapter?.info; },
    createBuffer(descriptor) {
      requireReady();
      const buffer = device.createBuffer(descriptor);
      buffers.add(buffer);
      return buffer;
    },
    releaseBuffer(buffer) {
      if (!buffers.delete(buffer)) return false;
      buffer.destroy();
      return true;
    },
    async createKernel({ code, label, entryPoint = 'main' }) {
      requireReady();
      const module = await compileModule(device, code, label);
      requireReady();
      const kernel = await device.createComputePipelineAsync({ label, layout: 'auto', compute: { module, entryPoint } });
      requireReady();
      kernels.add(kernel);
      return kernel;
    },
    createBindGroup(kernel, entries) {
      requireKernel(kernel);
      return device.createBindGroup({ layout: kernel.getBindGroupLayout(0), entries });
    },
    encode,
    dispatch(kernel, bindGroup, workgroups) {
      requireKernel(kernel);
      const encoder = device.createCommandEncoder();
      encode(encoder, kernel, bindGroup, workgroups);
      device.queue.submit([encoder.finish()]);
    },
    dispose() {
      if (state === 'disposed') return;
      state = 'disposed';
      releaseBuffers();
      device?.destroy();
      onState?.('disposed');
    }
  };
}

function validWorkgroup(count, limit) {
  return Number.isInteger(count) && count > 0 && count <= limit;
}
