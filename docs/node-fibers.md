# Connect a timeline to scene nodes and instances

[![Phase Field, an array of opal lights on a copper and slate turntable](images/phase-field.png)](../examples/node-fibers/sculpture.mjs)

## Try Phase Field

Run `python -m http.server 8000 --bind 127.0.0.1` at the repository root and open [Phase Field](http://127.0.0.1:8000/examples/node-fibers/) in a WebGL 2 browser. Tap or click a lamp, drag across the array, or focus the sculpture and press Enter or Space. Touch gestures leave vertical scrolling and pinch zoom available. With playback paused or reduced motion enabled, each touch creates a stationary wave. Play resumes motion from that shape.

[Pointer input](../src/engine/surface_input.js) is normalized against the visible surface. [The effect](../examples/node-fibers/ripples.mjs) projects the moving lamp centres into the camera to choose a source, then propagates at most six impulses in table space. The playhead can loop or seek without reversing a pulse. Each frame starts from the timeline pose, so displacements never accumulate. The glass and its copper cup move together, dipping into the lined socket and floating clear of the rim.

The [surface finishes](../examples/node-fibers/finishes.mjs) preserve the highlights from the sun and rim lights on milky opal glass. Rolled copper profiles surround a textured insert. A viewing ray intersects the socket wall and floor so the nearer lip hides the far surface as the table turns. Each pool reads its lamp’s transform buffer and fades with height. A shared 128 × 128 texture supplies grain and relief, with filtered mip levels for small features. The four instanced draws cover the globes, cups, rims and inserts.

See [camera input and drawing resolution](interaction.md) for the frame loop and responsive sampling.

Use **Sun elevation** to move the sun independently. The [program](../examples/node-fibers/sculpture.mjs) combines the lamp timeline with a [vector graph](vector-graphs.md) for the light rig. The timeline supplies numbers. Your JavaScript chooses which objects can receive them. The [player](../examples/node-fibers/main.mjs) owns playback, resizing, reduced motion and recovery after context loss.

## Drive several objects with one sample

This example assumes two existing instanced meshes named `globes` and `cups` with the same local coordinate system, a scene light and a standard material. Use the same version 2 tracks and slots as [material fibers](../FIBERS.md).

```js
import {loadTimeline} from './src/animation.mjs';
import {createNodeFiber} from './src/engine/index.js';

const keys = (a, b) => [
  {at: 0, value: a, ease: 'smooth'},
  {at: 1000, value: b, ease: 'linear'}
];
const timeline = loadTimeline({
  version: 2, scene: 'lift', duration_ms: 1000,
  tracks: {x: keys(1, 1), y: keys(0, 2), z: keys(0, 0), power: keys(0.2, 1)},
  fibers: [
    {tracks: ['x', 'y', 'z'], slot: 'lift'},
    {track: 'power', slot: 'brightness'}
  ]
});
const link = createNodeFiber(timeline, {
  lift: [
    {mesh: globes, instance: 0, property: 'position'},
    {mesh: cups, instance: 0, property: 'position'}
  ],
  brightness: [
    {node: light, property: 'intensity'},
    {material: glass, property: 'emissiveIntensity'}
  ]
});

function draw(timeMs) {
  link.sample(timeMs);
  renderer.render(scene, camera);
}
draw(500);
// When removing this scene, call link.dispose().
```

Each call samples the timeline once, validates the numbers, writes the connected values and flushes each affected mesh. The returned pose is reused on the next call. Copy it if you need a snapshot. There is no background loop. You can seek to any time or hold a pose.

| Destination | Supported values |
| --- | --- |
| `{node, property}` | Local `position`, `rotation` and `scale` take three tracks. Append X, Y or Z for one component, for example `rotationY` in radians. Leave automatic matrix updates enabled. |
| Light node | `color` takes three linear RGB tracks. `intensity` takes one track. |
| `{material, property}` | Linear RGB `color` or `emissive`. One track for `opacity`, `roughness`, `metalness` or `emissiveIntensity` where available. Configure blending on the material first. |
| `{mesh, instance, property}` | Three tracks for local `position` or linear RGB `color`. Translation preserves rotation and scale. Allocate colors with `mesh.setColorAt` before connecting. |
| `{attribute, index}` | One to four tracks for a float32 vertex or instance attribute. Each slot writes one row. [Custom shader example](vector-graphs.md#stream-a-custom-shader-attribute) |
| `{cell}` | A writable numeric `value` or an existing `Float32Array` of two to four components, for example a shader uniform. |

Use up to 64 slots. Each slot takes a destination or a nonempty list. An overlapping write such as binding both `position` and `positionY` on the same node is rejected. Keep object identities, writable properties and backing arrays stable for the life of the link. Dispose and reconnect it when replacing storage. Disposing a link leaves scene resources under your control.

## Edit instance data directly

Use `createInstanceUpdates` for motion driven by simulation or user input. It works on a writable `InstancedMesh` with float32 attributes. Keep [static cells](instance-cells.md) for fixed placements.

```js
import {createInstanceUpdates} from './src/engine/index.js';

const edits = createInstanceUpdates(mesh, {expandBounds: true, mergeGap: 15});
edits.setPosition(7, 2, 1, 0).setPosition(44, 9, 1, 0);
const changedComponents = edits.flush();
renderer.render(scene, camera);
edits.dispose();
```

- `setPosition`, `setColor(index, r, g, b)` and `setMatrixAt(index, matrix)` write to CPU storage immediately. Supply a Matrix4 or 16 column-major components. Indices address allocated capacity, including temporarily hidden instances. Flush before drawing.
- `flush()` returns the number of changed scalar components. The actual transfer may include gaps. The updater combines pending ranges, increments each affected attribute version once and limits each attribute to 16 spans. A missed version or an external full update can require a full transfer.
- `mergeGap` counts float components, with a default of zero. Larger values trade more bytes for fewer GPU calls. For dense animation compare with writing the entire array and setting `needsUpdate` once.
- With the default `expandBounds: false`, moving instances invalidates cached bounds. Set it to true to grow an existing sphere conservatively without scanning all instances. The node fiber uses this option and a gap of 15. After long travel call `mesh.computeBoundingSphere()` to tighten the sphere. Recompute geometry bounds after editing vertices.

## What the tests measure

In the [instrumented vertex store test](../test/retained-bindings.test.mjs), moving eight separated instances in a 4,096-instance mesh queued eight 12-byte uploads after the initial draw. That is 96 bytes compared with 262,144 bytes for a full matrix buffer. Holding the pose for ten draws queued no more matrix uploads. These are byte counts from recorded WebGL calls. Use a GPU timer to measure elapsed time on your hardware.

The [browser test](../test/node-fibers-browser.test.mjs) also renders the sculpture using ordinary scene writes and compares the frames at two viewport sizes. Repeating an unchanged WebKit draw occasionally shifted up to three pixels by one RGB level in our tests, including the direct reference. On WebKit we require an exact two-of-three value at each affected pixel, reject changes in alpha, larger shifts or more than four varying pixels, and compare the resulting frames exactly. Run it with `node --test test/node-fibers-browser.test.mjs` after setting `AFTERFRAME_PLAYWRIGHT_ROOT` to a project with Playwright installed and `AFTERFRAME_BROWSER` to `chromium`, `edge`, `firefox` or `webkit`. Without the Playwright root the test checks the timeline and transforms only.
