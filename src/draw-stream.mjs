// The caller binds the program, vertex array and framebuffer. One stream
// belongs to one context generation. No queries or allocation per single draw.
export function createDrawStream(gl, { onSubmit, multiDraw } = {}) {
  let extension = multiDraw;
  function draw(mode, first, count, indexType = 0, instances = null) {
    if (count === 0 || instances === 0) return;
    if (indexType) {
      if (instances == null) gl.drawElements(mode, count, indexType, first);
      else gl.drawElementsInstanced(mode, count, indexType, first, instances);
    } else {
      if (instances == null) gl.drawArrays(mode, first, count);
      else gl.drawArraysInstanced(mode, first, count, instances);
    }
    onSubmit?.(count, mode, instances ?? 1);
  }

  // Indexed offsets are bytes, including the scalar fallback. Use an explicit
  // active prefix so reusable typed arrays can have spare capacity.
  function batch(mode, starts, counts, length = counts.length, indexType = 0, instances = null) {
    if (!Number.isSafeInteger(length) || length < 0 || length > starts.length ||
        length > counts.length || (instances != null && length > instances.length)) {
      throw new RangeError('Batch exceeds the supplied ranges');
    }
    if (!length) return;
    if (extension === undefined) extension = gl.getExtension('WEBGL_multi_draw') ?? null;
    if (!extension) {
      for (let i = 0; i < length; i++) draw(mode, starts[i], counts[i], indexType, instances?.[i]);
      return;
    }
    if (indexType) {
      if (instances == null) extension.multiDrawElementsWEBGL(mode, counts, 0, indexType, starts, 0, length);
      else extension.multiDrawElementsInstancedWEBGL(mode, counts, 0, indexType, starts, 0, instances, 0, length);
    } else {
      if (instances == null) extension.multiDrawArraysWEBGL(mode, starts, 0, counts, 0, length);
      else extension.multiDrawArraysInstancedWEBGL(mode, starts, 0, counts, 0, instances, 0, length);
    }
    if (onSubmit) {
      let elements = 0;
      for (let i = 0; i < length; i++) elements += counts[i] * (instances?.[i] ?? 1);
      onSubmit(elements, mode, 1);
    }
  }
  return Object.freeze({ draw, batch });
}

// A bounded asynchronous timer. Never takes over another profiler's query.
// Call poll on a later frame. Discard the whole queue across disjoint periods.
export function createGpuTimer(gl, { capacity = 4 } = {}) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 32) throw new RangeError('Expected 1 to 32 slots');
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = [], pool = [];
  let current = null, disposed = false;
  function clear(lost) {
    for (const query of pending) if (!lost) gl.deleteQuery(query);
    for (const query of pool) if (!lost) gl.deleteQuery(query);
    pending.length = pool.length = 0;
    if (current && !lost) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      gl.deleteQuery(current);
    }
    current = null;
  }
  function live() {
    if (disposed || !ext) return false;
    if (gl.isContextLost()) { clear(true); disposed = true; return false; }
    return true;
  }
  function begin() {
    if (!live() || current || pending.length >= capacity ||
        gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return false;
    current = pool.pop() ?? gl.createQuery();
    if (!current) return false;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, current);
    return true;
  }
  function end() {
    if (!live() || !current) return false;
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    pending.push(current);
    current = null;
    return true;
  }
  function poll() {
    if (!live() || current || !pending.length) return null;
    const query = pending[0];
    const available = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { clear(false); return null; }
    if (!available) return null;
    const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
    pool.push(pending.shift());
    return Number.isFinite(ns) && ns >= 0 ? ns / 1e6 : null;
  }
  function dispose() {
    if (disposed) return;
    clear(gl.isContextLost());
    disposed = true;
  }
  return Object.freeze({ supported: !!ext, begin, end, poll, dispose });
}
