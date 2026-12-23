# Draw streams and GPU timings

Afterframe's mesh and timeline renderers use the same WebGL 2 draw stream. In a custom pass, use `resources.stream` inside `createWebGL2Renderer`. Bind the program, framebuffer, vertex array and other state first. Each restored context has a new stream.

```js
import { createDrawStream } from './src/draw-stream.mjs'

const stream = createDrawStream(gl)
stream.draw(gl.TRIANGLES, 0, 36, gl.UNSIGNED_SHORT, 12)
```

This call draws twelve instances of the same indexed geometry. The optional fourth argument is the unsigned index type. Pass zero or omit it to draw arrays. The second argument is a **byte offset** for indices or a **vertex number** for arrays. An absent instance count selects a non-instanced draw. Zero instances or zero elements skip the draw.

## Batch compatible ranges

```js
// Two adjacent triangles in a Uint16 index buffer, with spare capacity.
const starts = Int32Array.of(0, 6, 0)
const counts = Int32Array.of(3, 3, 0)
stream.batch(gl.TRIANGLES, starts, counts, 2, gl.UNSIGNED_SHORT)
```

Batch only ranges sharing all GPU state. Reuse the arrays and vary the active length. Optionally pass a sixth `Int32Array` with per-range instance counts. The stream requests `WEBGL_multi_draw` on the first batch and caches availability. For N compatible active ranges this reduces N WebGL draw calls to one when supported. Other devices submit each nonempty range in order. Shaders using `gl_DrawID` need an explicit fallback shader and per-draw IDs on those devices. For scalar draw testing, pass `{ multiDraw: null }` when constructing the stream.

An optional `onSubmit(count, mode, copies)` callback runs once per GPU command. Hardware batches report total elements including all instances and one copy. Multiply count by copies to aggregate the work across both paths. Treat all inputs as trusted geometry. Check index bounds, alignment and element counts at ingestion, outside the render loop.

## Measure without waiting for the GPU

```js
import { createGpuTimer } from './src/draw-stream.mjs'

const timer = createGpuTimer(gl, { capacity: 4 })
function frame() {
  const ms = timer.poll()
  if (ms !== null) recordSample(ms)
  const measuring = timer.begin()
  try {
    render()
  } finally {
    if (measuring) timer.end()
  }
}
// When the pass is retired
timer.dispose()
```

`poll()` returns the oldest ready sample in milliseconds, or `null`. `begin()` skips a sample when timers are unavailable, another profiler owns the target, or the queue is full. The timer never spins or requests an unavailable result. It discards pending samples when the GPU reports a disjoint period. Recreate it after context restoration. Do not nest timers on the same context.

Timing is opt-in and uses `EXT_disjoint_timer_query_webgl2`. Compare alternating runs at the same resolution, lighting and content. GPU time excludes JavaScript, layout and display pacing. Batching saves submission work. Pixel and vertex load still depend on the scene. See [benchmarking](BENCHMARKING.md) and [partial instance updates](docs/mesh-updates.md).
