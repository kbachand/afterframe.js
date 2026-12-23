# Vector graphs for scene animation

Use `compileVectorGraph(timeline, definitions)` when one animated quantity should drive several related properties. A moving light can change direction, intensity and color together. The same direction can drive a highlight in a custom shader.

The graph lives in host code. Existing version 2 scene files and [direct node fibers](node-fibers.md) work unchanged. The [interactive sculpture](../examples/node-fibers/) uses a separate graph for daylight so lighting can change while motion is paused.

## Animate a light

Run this example from the repository root. It uses the scene graph without requiring a WebGL context.

```js
import {loadTimeline} from './src/animation.mjs';
import {DirectionalLight, compileVectorGraph, createNodeFiber} from './src/engine/index.js';

const clock = loadTimeline({
  version: 2, scene: 'daylight', duration_ms: 10000,
  tracks: {sunrise: [
    {at: 0, value: 0, ease: 'linear'},
    {at: 10000, value: 1, ease: 'linear'}
  ]},
  fibers: [{track: 'sunrise', slot: 'phase'}]
});
const graph = compileVectorGraph(clock, {
  path:      {op: 'mix', args: [[-1, .05, .2], [-.1, 1, .3], 'phase']},
  direction: {op: 'normalize', args: ['path', [0, 1, 0]]},
  elevation: {op: 'dot', args: ['direction', [0, 1, 0]]},
  day:       {op: 'smoothstep', args: [.05, .9, 'elevation']},
  tint:      {op: 'mix', args: [[1, .24, .06], [1, .96, .91], 'day']},
  power:     {op: 'mix', args: [.1, 3, 'day']}
});

const sun = new DirectionalLight();
const sunUniform = {value: new Float32Array(3)};
const light = createNodeFiber(graph, {
  direction: [{node: sun, property: 'position'}, {cell: sunUniform}],
  tint: {node: sun, property: 'color'},
  power: {node: sun, property: 'intensity'}
});

light.sample(5000);
console.log(sun.intensity, sunUniform.value);
light.dispose();
```

The light points toward its default target at the origin. The shader cell stores the direction **toward** the sun. Multiply it by `-1` to obtain the incoming ray for reflection. The color endpoints are linear RGB. Mixing two directions and normalizing the result keeps unit length, but angular speed varies. For opposite endpoints, choose a fallback direction or animate through a third direction.

## Connect values

Each definition has an `op` and an ordered `args` array. Each argument can be a finite number, a constant array of two to four numbers, a slot name such as `'phase'`, or a raw timeline track such as `{track: 'sunrise'}`. A raw track is always scalar and works with a timeline that has no fiber declarations.

- Declare up to 64 operations. Use the same identifier rules as fiber slots. Names must be unique across source slots and operations. Forward references work. Unknown references, cycles and incompatible widths fail at compilation.
- Inspect `graph.widths` for the scalar or vector width of every named slot and result. The compiler copies constant arrays. Create a new graph to change them.
- Pass any nonempty subset of source slots and computed results to `createNodeFiber`. Bind each name to one destination or a list. The [destination table](node-fibers.md) covers transforms, lights, materials, mesh instances and uniform cells.
- Create multiple connections from one graph. Each connection retains independent working storage. Call `sample(timeMs)` before drawing. The return value is the reused raw track pose. To read a computed result, bind a cell as in the example.

## Operations

The first eight operations apply component by component. A scalar broadcasts across a vector. All vector arguments of an operation must have the same width.

| Operation | Arguments | Result |
| --- | --- | --- |
| `add` | `a, b` | Sum |
| `subtract` | `a, b` | Difference `a - b` |
| `multiply` | `a, b` | Product |
| `mix` | `a, b, t` | Linear interpolation with exact endpoints. Values outside 0–1 extrapolate. |
| `clamp` | `x, low, high` | Restricts `x` to the inclusive range. Requires `low <= high`. |
| `smoothstep` | `low, high, x` | Smooth cubic ramp from 0 to 1. Requires `low < high`. |
| `sin` | `phase` | Sine of each angle in radians, with zero at the origin |
| `cos` | `phase` | Cosine of each angle in radians, with one at the origin |
| `vec` | Two to four scalars | A vector in argument order |
| `length` | One vector | Euclidean length |
| `dot` | Two vectors | Scalar dot product |
| `cross` | Two three-component vectors | Right-handed cross product |
| `normalize` | `vector`, optional `fallback` vector | Unit direction. For zero length, normalize the fallback or return zero. |
| `reflect` | `incident, normal` | Reflection about the normalized surface normal, preserving incident magnitude. A zero normal leaves the input unchanged. |

## Drive a wave and a moving object together

A phase can move a light around a circular path and update a shader's wave heights with one sample. Reuse the `clock` above, which maps 10 seconds to the range 0–1. Multiply by `2 * Math.PI` for one turn. The three offsets put adjacent wave crests a third of a turn apart.

```js
const waves = compileVectorGraph(clock, {
  angle: {op: 'multiply', args: ['phase', 2 * Math.PI]},
  x: {op: 'cos', args: ['angle']},
  z: {op: 'sin', args: ['angle']},
  orbit: {op: 'vec', args: ['x', .4, 'z']},
  phases: {op: 'add', args: ['angle', [0, 2 * Math.PI / 3, 4 * Math.PI / 3]]},
  heights: {op: 'sin', args: ['phases']}
});

const lamp = new DirectionalLight();
const ripple = {value: new Float32Array(3)};
const motion = createNodeFiber(waves, {
  orbit: {node: lamp, property: 'position'},
  heights: {cell: ripple}
});
motion.sample(2500); // Quarter turn, with the light near (0, .4, 1).
console.log(lamp.position.toArray(), ripple.value);
motion.dispose();
```

Bind `ripple` to a three-component shader input to displace vertices, or send `heights` to a three-component attribute row. Use separate source slots for independent controls so an unchanged branch can reuse its results.

## Stream a custom shader attribute

For a field of lit windows, you can connect a single daylight signal to a scene light, a shader uniform and selected instances. For the graph above, create a float32 attribute on the geometry of an instanced mesh. Declare `in vec3 windowTint;` in its custom vertex shader and read it when computing the surface color.

```js
import {InstancedBufferAttribute, DynamicDrawUsage, createAttributeUpdates} from './src/engine/index.js';

const colors = new InstancedBufferAttribute(new Float32Array(4096 * 3), 3);
colors.setUsage(DynamicDrawUsage);
geometry.setAttribute('windowTint', colors);

const windows = createNodeFiber(graph, {
  tint: [{attribute: colors, index: 7}, {attribute: colors, index: 4095}],
  direction: {cell: sunUniform}
});
windows.sample(5000); // Flushes both rows before the next draw.
windows.dispose();

// A simulation can also write outside a timeline.
const edits = createAttributeUpdates(colors);
edits.set(7, [1, .59, .28]).set(9, [.3, .52, .9]);
const changed = edits.flush();
edits.dispose();
```

Use a number for scalar attributes and an array or typed array of matching width for vectors. Use ordinary, non-normalized float32 storage and separate backing ranges for independent writers. A row refers to the stored attribute index, including when one row is shared across several instances. Mark bounds dirty yourself if a custom shader displaces geometry. For instance transforms use [mesh targets](node-fibers.md) to keep culling bounds current.

The updater shares the 16-span limit and `mergeGap` option with [instance updates](node-fibers.md#edit-instance-data-directly). It validates each row before writing. Flush once per group of changes. Subsequent draws can use partial updates when the previous version is resident. Changing the array or resizing storage requires a new connection.

The [WebGL test](../test/attribute-pipeline-browser.test.mjs) compares this path against ordinary scene and full-buffer updates with a moving camera. After a three-component initialization it sends two changed float components for each color change, then zero bytes for a repeated sample.

## Sampling and performance

Compilation resolves names and validates the complete graph. Linking selects only the paths needed by the requested outputs. A sample reads the timeline once and evaluates each required operation at most once, even when several destinations share it. The graph reuses its instructions, cells, vector arrays and pose object across samples.

Each source has a precomputed list of dependent operations encoded in two 32-bit masks. When a source changes, the connection evaluates just those operations in dependency order. Shared operations run once even if several sources change. A failed evaluation forces a complete retry on the next sample. The fiber still reads live inputs at a repeated timestamp, validates connected storage and compares each destination. For example, after another system moves a bound instance, sampling the held pose restores its position and queues the changed components.

See the [paired CPU measurements](../benchmarks/node-fibers/README.md#propagate-independent-changes) for 16 independent controls with one, all or none moving.

For a shared output, pass an array of destinations to one slot. The connector groups rows by buffer and property, checks each owner's storage once per sample and records upload ranges directly. This works because each row has one writer in a connection. Standalone editors still support repeated writes and reversions before a flush. See the [1,024-instance CPU benchmark](../benchmarks/node-fibers/README.md) for the measured cost of held poses, repairs and full motion.

Scalars and numeric constants use JavaScript number precision. Source vectors and each computed vector are stored as float32. Reversed bounds, invalid edges or a nonfinite computed value abort the sample before scene writes. Keep the connected objects and their storage stable. Call `dispose()` before replacing them.

Run `node --test test/vector-graph.test.mjs test/vector-propagation.test.mjs test/node-fiber-updates.test.mjs` to check interpolation, direction and reflection math, independent connections, rejected graphs, live input changes, upload ranges and instance bounds.
