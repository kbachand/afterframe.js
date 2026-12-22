import { createWebGPUCompute } from '../../src/webgpu.mjs';

const motion = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> positions: array<vec2f>;

@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  positions[id.x] = positions[id.x] * 0.5;
}
`;

const triangle = /* wgsl */ `
@vertex fn vertex(@location(0) position: vec2f) -> @builtin(position) vec4f {
  return vec4f(position, 0.0, 1.0);
}

@fragment fn fragment() -> @location(0) vec4f {
  return vec4f(0.0, 1.0, 0.0, 1.0);
}
`;

async function readBuffer(buffer, ArrayType, length) {
  await buffer.mapAsync(GPUMapMode.READ);
  try {
    return Array.from(new ArrayType(buffer.getMappedRange(), 0, length));
  } finally {
    buffer.unmap();
  }
}

function assertValues(actual, expected, label) {
  if (!actual.every((value, index) => value === expected[index])) {
    throw new Error(`${label} differed. Received [${actual}]`);
  }
}

export async function verifyCompute() {
  let callbackError;
  const compute = await createWebGPUCompute({ onState: (_state, error) => { callbackError = error; } });
  let target;

  try {
    if (compute.state !== 'ready') {
      return { status: compute.state, reason: callbackError?.message ?? 'WebGPU adapter unavailable' };
    }

    const { device } = compute;
    const kernel = await compute.createKernel({ code: motion, label: 'Scale vertex positions' });
    const start = new Float32Array([-1, -1, 1, -1, 0, 1]);
    const vertices = compute.createBuffer({
      label: 'Shared compute and render positions', size: start.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
    const group = compute.createBindGroup(kernel, [{ binding: 0, resource: { buffer: vertices } }]);
    device.queue.writeBuffer(vertices, 0, start);

    const module = device.createShaderModule({ code: triangle });
    const render = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module, entryPoint: 'vertex',
        buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }]
      },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] }
    });
    target = device.createTexture({
      size: [32, 32], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
    });

    // The actual draw uses the shared GPU buffer. The copies only verify it.
    const positionReadback = compute.createBuffer({
      size: start.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const pixelReadback = compute.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    compute.encode(encoder, kernel, group, [3]);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1]
      }]
    });
    pass.setPipeline(render);
    pass.setVertexBuffer(0, vertices);
    pass.draw(3);
    pass.end();

    encoder.copyBufferToBuffer(vertices, 0, positionReadback, 0, start.byteLength);
    encoder.copyTextureToBuffer(
      { texture: target, origin: [16, 16, 0] }, { buffer: pixelReadback, bytesPerRow: 256 }, [1, 1, 1]
    );
    device.queue.submit([encoder.finish()]);
    const [positions, centerPixel] = await Promise.all([
      readBuffer(positionReadback, Float32Array, 6), readBuffer(pixelReadback, Uint8Array, 4)
    ]);

    assertValues(positions, [-0.5, -0.5, 0.5, -0.5, 0, 0.5], 'Shared vertex buffer');
    assertValues(centerPixel, [0, 255, 0, 255], 'Triangle center pixel');
    return { status: 'passed', positions, centerPixel, fallbackAdapter: compute.adapterInfo?.isFallbackAdapter };
  } finally {
    target?.destroy();
    compute.dispose();
  }
}

const output = globalThis.document?.querySelector('#result');
if (output) {
  try {
    const result = await verifyCompute();
    output.textContent = JSON.stringify(result, null, 2);
    output.dataset.status = result.status;
  } catch (error) {
    output.textContent = error.message;
    output.dataset.status = 'error';
  }
}
