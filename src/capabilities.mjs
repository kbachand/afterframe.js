// Read once after context creation and again after restoration. Do not probe
// vendor IDs, allocate a second context or issue synchronous timing queries.
export function inspectCapabilities(gl, host = globalThis) {
  if (!gl || typeof gl.drawArraysInstanced !== 'function' || gl.isContextLost()) {
    throw new TypeError('Expected a live WebGL 2 context');
  }
  const nav = host.navigator ?? {};
  const threads = Number.isSafeInteger(nav.hardwareConcurrency) && nav.hardwareConcurrency > 0
    ? nav.hardwareConcurrency : null;
  const memory = Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0 ? nav.deviceMemory : null;
  const [width, height] = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const texture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const buffer = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const samples = gl.getParameter(gl.MAX_SAMPLES);
  const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision ?? 0;
  if (![width, height, texture, buffer].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Drawing limits unavailable');
  }
  const extensions = new Set(gl.getSupportedExtensions() ?? []);
  const maxWidth = Math.min(width, buffer, texture), maxHeight = Math.min(height, buffer, texture);
  const compact = (threads !== null && threads <= 4) || (memory !== null && memory <= 4) ||
    Math.min(maxWidth, maxHeight) < 4096 || precision < 23;
  const workers = typeof host.Worker === 'function'
    ? Math.min(compact ? 1 : 4, Math.max(1, (threads ?? 2) - 1)) : 0;
  const profile = {
    threads, memoryGiB: memory, workers, compact,
    maxWidth, maxHeight, maxSamples: samples, fragmentPrecision: precision,
    pixelBudget: compact ? 1440000 : 4147200,
    reducedMotion: !!host.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    webGPUExposed: !!nav.gpu,
    gpuTimer: extensions.has('EXT_disjoint_timer_query_webgl2'),
    parallelCompile: extensions.has('KHR_parallel_shader_compile'),
    floatColor: extensions.has('EXT_color_buffer_float')
  };
  // Texture storage has its own limits, independent of the viewport.
  // Preserve the serialized profile while sharing the original GL queries.
  Object.defineProperties(profile, {
    maxTextureSize: { value: texture },
    maxRenderbufferSize: { value: buffer }
  });
  return Object.freeze(profile);
}

// Area and both axes matter. Preserve aspect to within a backing pixel, with
// a minimum of one pixel even for an extremely thin view.
export function fitDrawingBuffer(profile, cssWidth, cssHeight, dpr = 1) {
  const { maxWidth, maxHeight, pixelBudget } = profile;
  if (![maxWidth, maxHeight, pixelBudget].every(n => Number.isSafeInteger(n) && n >= 1) ||
      ![cssWidth, cssHeight, dpr, cssWidth * cssHeight].every(n => Number.isFinite(n) && n > 0)) {
    throw new RangeError('Expected positive drawing limits, area and pixel ratio');
  }
  const ratio = Math.min(dpr, maxWidth / cssWidth, maxHeight / cssHeight,
    pixelBudget / cssWidth, pixelBudget / cssHeight, Math.sqrt(pixelBudget / (cssWidth * cssHeight)));
  const width = Math.min(maxWidth, pixelBudget, Math.max(1, Math.floor(cssWidth * ratio)));
  const height = Math.min(maxHeight, Math.floor(pixelBudget / width), Math.max(1, Math.floor(cssHeight * ratio)));
  return { width, height };
}

// Bound the *working* color/depth set, including multisample storage and
// downsampled postprocessing. These are allocation budgets, not an estimate
// of the device's installed VRAM. Leave room for scene textures and buffers.
export function planPassResolution(profile, width, height, ratio, {hdr=true, samples=0, glow=true}={}) {
  if (!Number.isSafeInteger(samples) || samples < 0) throw new RangeError('Invalid sample count');
  const count = Math.min(samples, profile.maxSamples);
  const color = hdr && profile.floatColor ? 8 : 4;
  const attachments = color + 4;
  const perPixel = attachments * (1 + count) + (glow ? color : 0);
  const budgetBytes = (profile.compact ? 48 : 192) * 1024 * 1024;
  const limit = Math.min(profile.pixelBudget, Math.floor(budgetBytes / perPixel));
  const plan = fitDrawingBuffer({...profile, pixelBudget:limit}, width, height, ratio);
  return {...plan, bytesPerPixel:perPixel, attachmentBytes:plan.width * plan.height * perPixel, budgetBytes};
}

// For small, fine-detail canvases, supersample up to 2x on standard screens
// and keep native density through 3x on phones. Large screens don't spend
// the entire pixel budget on supersampling. Reserve colour, depth and MSAA
// storage using the same conservative allowance as planPassResolution.
export function detailPixelRatio(profile, width, height, density = 1) {
  if (![width,height,density,width*height].every(n => Number.isFinite(n) && n > 0)) {
    throw new RangeError('Expected positive display dimensions and pixel ratio');
  }
  const area = width*height;
  const extra = Math.sqrt((profile.compact ? 850000 : 1950000)/area);
  const target = Math.max(Math.min(density,3), Math.min(2,extra));
  const bytes = (profile.compact ? 48 : 192) * 1024 * 1024;
  const limit = Math.min(profile.pixelBudget, Math.floor(bytes / (8 * (1 + Math.min(profile.maxSamples,4)))));
  return Math.min(target, profile.maxWidth/width, profile.maxHeight/height,
    limit/width, limit/height, Math.sqrt(limit/area));
}
