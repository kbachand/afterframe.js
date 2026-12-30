# Perspective focus

Use `LensPass` in the final slot of an `EffectComposer` to combine depth-dependent defocus, optional glow and output conversion. It reads the existing color and depth attachments. A separate depth draw is unnecessary. Use a regular `OutputPass` for an edge-to-edge sharp view without the sampling cost.

```js
import * as AF from '../src/engine/index.js';

const depth = new AF.DepthTexture(1, 1);
const target = new AF.WebGLRenderTarget(1, 1, {depthTexture: depth});
const composer = new AF.EffectComposer(renderer, target);
const view = new AF.RenderPass(scene, camera);
const lens = new AF.LensPass(depth);
composer.addPass(view);
composer.addPass(lens);
composer.setSize(width, height, renderer.getPixelRatio());

function draw() {
  lens.focus(camera, camera.position.distanceTo(controls.target), {
    aperture: 12, radius: 6, band: .05, foreground: .5, falloff: .1, taps: 12
  });
  composer.render();
}
```

The example assumes a perspective camera aimed at the orbit target. For an off-axis subject, pass its positive distance along the view axis. Update the projection matrix before drawing after a field-of-view or clipping-plane change. On resize, call `composer.setSize` again. The same depth texture tracks the size.

For a surface at view distance `z`, the signed defocus is `1 - distance / z`. The shader computes this directly from perspective depth. A zero crossing selects the focal plane. Depth and alpha differences restrict cross-edge mixing. Objects with depth writes disabled inherit the focus of the surface behind them. As a screen-space approximation this cannot reveal hidden surfaces or reproduce a true optical aperture.

| Control | Effect |
| --- | --- |
| `band` | Absolute signed defocus kept sharp on either side of the plane |
| `aperture` | Pixel multiplier outside the sharp band |
| `radius` | Maximum filter radius in drawing-buffer pixels, capped at 24 |
| `foreground` | Near-side blur multiplier from 0 to 1 |
| `falloff` | Corner attenuation from 0 to 1 |
| `taps` | Samples per defocused pixel, rounded and clamped to 4 through 32 |

Start with small radii and use the GPU timings on your target device. Keep `falloff` and `aperture` at zero to check the underlying image. The lens can follow a `GlowPass`. Dispose the passes and composer when the view closes.
