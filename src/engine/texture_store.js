import {
  ClampToEdgeWrapping, RepeatWrapping, MirroredRepeatWrapping, NearestFilter,
  LinearFilter, LinearMipmapLinearFilter, HalfFloatType, SRGBColorSpace
} from './constants.js';

const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const typeName = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag).get;
const elements = Object.getOwnPropertyDescriptor(typedArray, 'length').get;
// One cache per WebGL2 context. Target attachments and ordinary textures use
// the same ownership table so an initialization pass never duplicates an image.
export function createTextureStore(gl, info, limits = null) {
  const textures = new Map(), targets = new Map();
  const tex = gl.TEXTURE_2D, fb = gl.FRAMEBUFFER, rb = gl.RENDERBUFFER;
  const maxTexture = limits?.maxTextureSize ?? gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maxTarget = Math.min(maxTexture, limits?.maxRenderbufferSize ?? gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  const maxSamples = limits?.maxSamples ?? gl.getParameter(gl.MAX_SAMPLES);
  const floatTarget = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;
  const wraps = new Map([[ClampToEdgeWrapping, gl.CLAMP_TO_EDGE], [RepeatWrapping, gl.REPEAT],
    [MirroredRepeatWrapping, gl.MIRRORED_REPEAT]]);
  const sampleCounts = new Map();
  const colorSamples = [gl.COLOR_ATTACHMENT0];
  const colorDepthSamples = [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT];
  const fallbackPixel = new Uint8Array([255, 255, 255, 255]);
  const bound = [];
  let current = null, activeUnit = -1, stateVersion = 0;
  info.memory.textures ??= 0;

  function activate(unit) {
    if (activeUnit !== unit) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      activeUnit = unit;
    }
  }
  // Sampling a material never requires making a unit active when its image
  // is already current. Updates and framebuffer allocation still require it.
  function select(unit, entry) {
    if (bound[unit] === entry) return;
    activate(unit);
    gl.bindTexture(tex, entry ? entry.handle : null);
    bound[unit] = entry;
  }
  function removeImage(texture) {
    const entry = textures.get(texture);
    if (!entry) return;
    texture.removeEventListener('dispose', entry.release);
    gl.deleteTexture(entry.handle);
    for (let i = 0; i < bound.length; i++) if (bound[i] === entry) bound[i] = null;
    textures.delete(texture);
    info.memory.textures--;
  }
  function imageFor(texture) {
    let entry = textures.get(texture);
    if (entry) return entry;
    const handle = gl.createTexture();
    if (!handle) throw new Error('Texture allocation failed');
    entry = { handle, texture, version: -1, owner: null, release() {
      if (entry.owner) removeTarget(entry.owner);
      else removeImage(texture);
    } };
    texture.addEventListener('dispose', entry.release);
    textures.set(texture, entry);
    info.memory.textures++;
    return entry;
  }
  function configure(texture, mipmaps) {
    const depth = texture.isDepthTexture, compare = depth && texture.compareFunction != null;
    // Filter shadow comparisons in the fragment shader. Hardware interpolation
    // of depth tests is implementation-defined, even with a complete texture.
    const min = compare || texture.minFilter === NearestFilter ? gl.NEAREST :
      mipmaps && texture.minFilter === LinearMipmapLinearFilter ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR;
    gl.texParameteri(tex, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(tex, gl.TEXTURE_MAG_FILTER, compare || texture.magFilter === NearestFilter ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(tex, gl.TEXTURE_WRAP_S, wraps.get(texture.wrapS) ?? gl.CLAMP_TO_EDGE);
    gl.texParameteri(tex, gl.TEXTURE_WRAP_T, wraps.get(texture.wrapT) ?? gl.CLAMP_TO_EDGE);
    if (depth) {
      gl.texParameteri(tex, gl.TEXTURE_COMPARE_MODE, compare ? gl.COMPARE_REF_TO_TEXTURE : gl.NONE);
      if (compare) gl.texParameteri(tex, gl.TEXTURE_COMPARE_FUNC, texture.compareFunction);
    }
    if (aniso && !depth) gl.texParameterf(tex, aniso.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(maxAniso, Math.max(1, texture.anisotropy || 1)));
  }
  function formatFor(texture, attachment) {
    if (texture.type === HalfFloatType && (!attachment || floatTarget)) return gl.RGBA16F;
    return texture.colorSpace === SRGBColorSpace ? gl.SRGB8_ALPHA8 : gl.RGBA8;
  }
  function upload(texture, entry) {
    const image = texture.image;
    const width = image?.videoWidth || image?.naturalWidth || image?.width || 0;
    const height = image?.videoHeight || image?.naturalHeight || image?.height || 0;
    if (width > maxTexture || height > maxTexture) throw new RangeError('Image exceeds WebGL texture size');
    const empty = !width || !height || image.complete === false;
    const format = formatFor(texture, false);
    const type = format !== gl.RGBA16F ? gl.UNSIGNED_BYTE : typeName.call(image?.data) === 'Float32Array' ? gl.FLOAT : gl.HALF_FLOAT;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, texture.unpackAlignment ?? 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, Boolean(texture.flipY));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, Boolean(texture.premultiplyAlpha));
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    let partial = false;
    if (empty || !texture.isDataTexture) entry.plain = false;
    if (texture.isDepthTexture) {
      gl.texImage2D(tex, 0, gl.DEPTH_COMPONENT24, width || 1, height || 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    } else if (empty) {
      gl.texImage2D(tex, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallbackPixel);
    } else if (texture.isDataTexture || texture.isRenderTargetTexture) {
      const region = texture.updateRect, data = image.data;
      // New contexts, skipped versions, resized/replaced buffers and full
      // invalidations all need a complete upload. The row stride is in pixels.
      const plain = !texture.flipY && !texture.premultiplyAlpha && texture.unpackAlignment === 1;
      if (texture.isDataTexture && region && region.version === texture.version && entry.version === texture.version - 1 &&
          entry.width === width && entry.height === height && entry.format === format && entry.type === type &&
          data && entry.data === data && elements.call(data) === 4 * width * height && plain && entry.plain) {
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
        try {
          gl.texSubImage2D(tex, 0, region.x, region.y, region.width, region.height, gl.RGBA, type,
            data, 4 * (region.y * width + region.x));
          partial = true;
        } finally { gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); }
      } else {
        gl.texImage2D(tex, 0, format, width, height, 0, gl.RGBA, type, data ?? null);
        entry.width = width; entry.height = height; entry.format = format; entry.type = type;
        entry.data = data; entry.plain = plain;
      }
    } else {
      gl.texImage2D(tex, 0, format, gl.RGBA, type, image);
    }
    const mipmaps = texture.generateMipmaps && !texture.isDepthTexture;
    // Subimage writes preserve the texture's sampling parameters. Reapply
    // them after an explicit state reset or a change to the texture settings.
    if (!partial || entry.stateVersion !== stateVersion || entry.mipmaps !== mipmaps ||
        entry.minFilter !== texture.minFilter || entry.magFilter !== texture.magFilter ||
        entry.wrapS !== texture.wrapS || entry.wrapT !== texture.wrapT || entry.anisotropy !== texture.anisotropy) {
      configure(texture, mipmaps);
      if (texture.isDataTexture) {
        entry.stateVersion = stateVersion; entry.mipmaps = mipmaps;
        entry.minFilter = texture.minFilter; entry.magFilter = texture.magFilter;
        entry.wrapS = texture.wrapS; entry.wrapT = texture.wrapT; entry.anisotropy = texture.anisotropy;
      }
    }
    if (mipmaps) gl.generateMipmap(tex);
  }
  function bind(texture, unit = 0) {
    if (!texture) { select(unit, null); return; }
    let entry = bound[unit];
    if (entry?.texture !== texture) {
      entry = imageFor(texture);
      select(unit, entry);
    }
    if (entry.version !== texture.version || entry.compare !== texture.compareFunction) {
      try {
        activate(unit);
        if (entry.owner) configure(texture, texture.generateMipmaps);
        else upload(texture, entry);
        entry.version = texture.version;
        entry.compare = texture.compareFunction;
      } catch (error) {
        if (!entry.owner) removeImage(texture);
        throw error;
      }
    }
  }
  function removeTarget(target) {
    const record = targets.get(target);
    if (!record) return;
    target.removeEventListener('dispose', record.release);
    targets.delete(target);
    if (current === record) {
      current = null;
      gl.bindFramebuffer(fb, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    for (const handle of record.frames) gl.deleteFramebuffer(handle);
    for (const handle of record.buffers) gl.deleteRenderbuffer(handle);
    for (const texture of record.images) removeImage(texture);
  }
  function supportedSamples(format) {
    if (!sampleCounts.has(format)) sampleCounts.set(format, gl.getInternalformatParameter(rb, format, gl.SAMPLES));
    return sampleCounts.get(format);
  }
  function samplesFor(requested, color, depth) {
    if (!(requested > 0) || !maxSamples) return 0;
    const allowed = Math.min(requested, maxSamples);
    const colors = supportedSamples(color), depths = depth && supportedSamples(depth);
    // Never silently round a two-sample mobile budget up to four samples.
    let count = 0;
    for (const n of colors) if (n <= allowed && n > count && (!depths || depths.includes(n))) count = n;
    return count;
  }
  function allocate(target) {
    const width = Math.max(1, Math.min(maxTarget, Math.floor(target.width)));
    const height = Math.max(1, Math.min(maxTarget, Math.floor(target.height)));
    const color = formatFor(target.texture, true);
    const depth = target.stencilBuffer ? gl.DEPTH24_STENCIL8 :
      target.depthTexture || target.depthBuffer ? gl.DEPTH_COMPONENT24 : 0;
    const depthSlot = target.stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
    // Shadow maps write directly to a sampleable depth image. A discarded
    // RGBA8 attachment would cost another 64 MiB for a 4096² atlas.
    const depthOnly = target.depthOnly === true && !!target.depthTexture;
    const samples = depthOnly ? 0 : samplesFor(target.samples, color, depth);
    const record = { target, width, height, color, depth, frames: [], buffers: [], images: [],
      release: () => removeTarget(target) };
    targets.set(target, record);
    target.addEventListener('dispose', record.release);
    function frame() {
      const handle = gl.createFramebuffer();
      if (!handle) throw new Error('Framebuffer allocation failed');
      record.frames.push(handle);
      gl.bindFramebuffer(fb, handle);
      return handle;
    }
    function attachment(texture, slot, format, channels, type) {
      const entry = imageFor(texture);
      if (entry.owner && entry.owner !== target) throw new Error('Texture already belongs to a render target');
      entry.owner = target;
      record.images.push(texture);
      activate(0);
      select(0, entry);
      gl.texImage2D(tex, 0, format, width, height, 0, channels, type, null);
      configure(texture, texture.generateMipmaps);
      entry.version = texture.version;
      entry.compare = texture.compareFunction;
      gl.framebufferTexture2D(fb, slot, tex, entry.handle, 0);
    }
    function buffer(slot, format) {
      const handle = gl.createRenderbuffer();
      if (!handle) throw new Error('Renderbuffer allocation failed');
      record.buffers.push(handle);
      gl.bindRenderbuffer(rb, handle);
      if (samples) gl.renderbufferStorageMultisample(rb, samples, format, width, height);
      else gl.renderbufferStorage(rb, format, width, height);
      gl.framebufferRenderbuffer(fb, slot, rb, handle);
    }
    function checkFrame() {
      const status = gl.checkFramebufferStatus(fb);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete WebGL framebuffer ' + status);
    }
    try {
      record.resolved = frame();
      if (depthOnly) {
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
      } else attachment(target.texture, gl.COLOR_ATTACHMENT0, color, gl.RGBA,
        color === gl.RGBA16F ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE);
      if (target.depthTexture) {
        attachment(target.depthTexture, depthSlot, depth, target.stencilBuffer ? gl.DEPTH_STENCIL : gl.DEPTH_COMPONENT,
          target.stencilBuffer ? gl.UNSIGNED_INT_24_8 : gl.UNSIGNED_INT);
      } else if (depth && !samples) buffer(depthSlot, depth);
      checkFrame();
      record.draw = record.resolved;
      if (samples) {
        record.draw = frame();
        buffer(gl.COLOR_ATTACHMENT0, color);
        if (depth) buffer(depthSlot, depth);
        checkFrame();
      }
    } catch (error) {
      removeTarget(target);
      gl.bindFramebuffer(fb, null);
      throw error;
    } finally {
      gl.bindRenderbuffer(rb, null);
      select(0, null);
    }
    return record;
  }
  // The glass pass needs a separate, sampleable linear image, never the
  // attachment being written. MSAA already owns one for its final resolve.
  function canCapture(target) {
    if (!target?.reuseOpaque || current?.target !== target || target.depthOnly ||
        current.width !== target.width || current.height !== target.height ||
        !current.depth || current.color !== gl.RGBA16F || !gl.blitFramebuffer) return false;
    const t = target.texture;
    return !t.generateMipmaps && t.minFilter === LinearFilter && t.magFilter === LinearFilter &&
      t.wrapS === ClampToEdgeWrapping && t.wrapT === ClampToEdgeWrapping;
  }
  function captureColor(target, scratch) {
    if (current?.target !== target) throw new Error('Opaque pass changed render target');
    const {draw, resolved, width, height} = current;
    try {
      let destination = resolved, texture = target.texture;
      if (draw === resolved) {
        scratch.setSize(width, height);
        destination = (targets.get(scratch) ?? allocate(scratch)).draw;
        texture = scratch.texture;
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, draw);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, destination);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      return texture;
    } finally {
      // Keep the original depth and samples for glass and transparency.
      gl.bindFramebuffer(fb, draw);
    }
  }
  function resolve(record) {
    const { draw, resolved, width, height, target } = record;
    if (draw !== resolved) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, draw);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved);
      const mask = gl.COLOR_BUFFER_BIT | (target.depthTexture ? gl.DEPTH_BUFFER_BIT : 0);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, mask, gl.NEAREST);
      // Only the source renderbuffers are transient. The resolved textures
      // remain on DRAW_FRAMEBUFFER for postprocessing and sampling.
      if (target.discardSamples === true && record.depth !== gl.DEPTH24_STENCIL8 && gl.invalidateFramebuffer) {
        gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, record.depth ? colorDepthSamples : colorSamples);
      }
    }
    if (target.texture.generateMipmaps && !target.depthOnly) {
      activate(0);
      select(0, textures.get(target.texture));
      gl.generateMipmap(tex);
      select(0, null);
    }
  }
  function target(next) {
    if (current && current.target !== next) {
      resolve(current);
      current = null;
    }
    if (next) {
      current = targets.get(next) || allocate(next);
      // A write binding invalidates any shadow held in this allocation.
      current.shadowStamp = null;
      gl.bindFramebuffer(fb, current.draw);
      gl.viewport(0, 0, current.width, current.height);
    } else {
      gl.bindFramebuffer(fb, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
  }
  function dispose() {
    current = null;
    for (const target of targets.keys()) removeTarget(target);
    for (const texture of textures.keys()) removeImage(texture);
    invalidateBindings();
  }
  function invalidateBindings() {
    stateVersion++;
    bound.length = 0;
    activeUnit = -1;
  }
  function shadowStamp(map, stamp) {
    const allocation = targets.get(map);
    if (!allocation) return null;
    if (stamp) allocation.shadowStamp = stamp;
    return allocation.shadowStamp;
  }
  return { bind, target, canCapture, captureColor, shadowStamp, dispose, invalidateBindings, maxAnisotropy: maxAniso };
}
