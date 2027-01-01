# Draw a scene with one fragment shader

The [scene renderer](src/scene-renderer.mjs) pairs a compiled version 2 timeline with a WebGL 2 fragment shader. The renderer binds time, resolution and scalar tracks, then draws a fullscreen triangle. Your application controls playback, seeking and when to request the next frame.

## Make a gradient

Save this as `gradient.scene` and run `node bin/afterframe.mjs timeline gradient.scene > gradient.json`. The [scene language guide](FORMAT.md#compile-a-scene) also covers browser and Ruby compilation.

```text
scene gradient version 2
duration 2000
budget frame 20 min-scale 0.8
key intensity 0 0 linear
key intensity 2000 1 linear
```

Serve the JSON and the `src/` directory alongside this HTML over HTTP. The example draws a single pose at 500 milliseconds.

```html
<canvas width="800" height="450" style="width:100%;aspect-ratio:16/9"></canvas>
<script type="module">
  import { createSceneRenderer } from "./src/scene-renderer.mjs";

  const response = await fetch("./gradient.json");
  if (!response.ok) throw new Error("Could not load gradient.json");
  const canvas = document.querySelector("canvas");
  const renderer = createSceneRenderer(canvas, {
    program: await response.json(),
    fragment: `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform float uTime, intensity;
out vec4 color;
void main() {
  color = vec4(gl_FragCoord.x / uResolution.x, uTime, intensity, 1.);
}`,
    onState(state, error) {
      if (error) console.error(error);
      canvas.hidden = state !== "ready";
    },
    invalidate() { renderer.draw(500); }
  });
  renderer.draw(500);
</script>
```

## Shader contract

Supply a trusted, complete GLSL ES 3.00 fragment source, including the version, precision and output declaration. Use `gl_FragCoord` for the pixel position. The vertex shader uses `gl_VertexID` and requires no vertex buffers. Each successful draw submits one triangle. The renderer expects exclusive use of the canvas context.

| Active uniform | Bound value |
| --- | --- |
| `uniform vec2 uResolution` | Drawing-buffer width and height in pixels |
| `uniform float uTime` | Elapsed milliseconds divided by 1000 |
| `uniform float intensity` | Value of the matching `intensity` track at that time |

Track and uniform names match exactly, including case. Choose valid GLSL identifiers for the tracks you want to bind. The renderer reserves `uTime` and `uResolution`. Unused tracks and optimized-out uniforms are harmless. Matching active uniforms must be standalone values of the listed types. The renderer resolves their locations once per linked program.

## Sizing and playback

- `resize(width, height)` accepts positive integer dimensions at the desired full resolution, including any device pixel ratio you choose. Give the canvas a CSS display size independent of its buffer. The method returns whether the buffer changed.
- `draw(elapsedMs, intervalMs = 0)` samples the tracks and returns whether the frame was submitted successfully. Tracks clamp at the authored endpoints. The time uniform follows the supplied elapsed time. Use `elapsedMs % renderer.durationMs` for a loop.
- For continuous motion, pass the elapsed milliseconds since the last rendered frame as the second argument. A declared [frame budget](FRAME_BUDGET.md) may shrink the buffer. For a paused frame, inspection or a seek, omit the interval or pass zero to restore full resolution and reset the controller. Without a budget the scale stays at 1.
- Read `scale` for the current multiplier and `width` and `height` for the scaled canvas dimensions. Always pass the original full dimensions to `resize`.
- Call `dispose()` when removing the scene. Stop any pending frame requests in your application.

## Lifecycle

`onState(state, error)` can run during construction. The current `state` is one of `ready`, `unavailable`, `lost`, `error` or `disposed`. Show a fallback when the browser cannot create a context or compile a shader. Invalid timeline data, reserved track names and empty shader source throw before initialization. Shader compilation, linking and incompatible uniform types report an error through the callback.

An explicit size change and a successful context restoration call `invalidate()` to request a repaint. Automatic resolution changes are already covered by the current draw. After restoration the renderer rebuilds the program and its bindings. Reset your animation time anchor before resuming. Calls to `draw` outside the ready state return `false`.
