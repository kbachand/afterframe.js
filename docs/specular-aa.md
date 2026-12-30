# Steadier highlights on small, curved surfaces

A tiny highlight on a polished sphere can pass between pixel centers and disappear for a frame. Set `specularAA` on a `MeshStandardMaterial` or `MeshPhysicalMaterial` to spread direct highlights over the pixel footprint. This is most useful for glossy, smooth shapes such as glass beads, polished trim and dew.

```js
import { MeshPhysicalMaterial } from '../src/engine/index.js';

const enamel = new MeshPhysicalMaterial({
  color: 0x164751,
  roughness: 0.19,
  specularAA: true
});
```

The default is `false`. Choose the setting before shader preparation. Changing `enamel.specularAA` at runtime selects a separate cached program without setting `needsUpdate`. The first use of each variant can compile a shader.

## What changes

The shader measures how the interpolated surface normal changes across a pixel, before any alpha cutoff or bump mapping. It adds twice the estimated normal variance of a one-pixel box to the squared GGX width, capped at an additional 0.0625. This widens the direct highlight as a curved object recedes. The shader also widens the existing peak clamp on very glossy surfaces to limit changes in brightness. The authored roughness, indirect reflections, diffuse color, depth and silhouette stay intact.

The filter adds fragment arithmetic and two screen-space derivatives. It adds no draws, texture reads, history buffers or per-frame CPU measurements. It skips flat shading, unlit and depth materials. The filter measures geometry only. Use filtered textures for fine detail in normal and bump maps. A custom lighting extension must retain the built-in direct GGX calculation to benefit.

## Measuring flicker

`test/specular-aa.test.mjs` moves a 24-pixel sphere through 64 subpixel alignments. A white directional light illuminates a black surface with no indirect reflection. For each alignment, the test sums the linear red channel in an 8 × 8 patch around the highlight. A smaller range at a similar mean indicates a steadier glint. The test also checks a constant-normal plane and verifies a single draw per image.

One run on Edge 159, Windows, GeForce GTX 1080 Ti, ANGLE D3D11 produced these results in an RGBA8 target. Compare within each row because the lights differ.

| Material and illumination | Original range | Filtered range | Original mean | Filtered mean |
| --- | ---: | ---: | ---: | ---: |
| Roughness 0.19, one light at 0.1 | 16–66 | 26–36 | 32.64 | 30.63 |
| Roughness 0.025, two lights at 0.375 each | 0–172 | 16–32 | 26.58 | 23.64 |
| Roughness 0.15, mapped material, two lights at 0.05 each | 8–164 | 24–41 | 34.39 | 31.08 |

The plane's maximum channel difference was zero. The lower means on the sphere illustrate the tradeoff. Spreading a highlight can leave some samples below an 8-bit target's quantization threshold. This is an image stability check. Measure GPU time separately on the intended device.

Run `node --test test/specular-aa.test.mjs` from the repository root. To include the pixel test, set `AFTERFRAME_PLAYWRIGHT_ROOT` to a directory with Playwright installed and `AFTERFRAME_BROWSER` to `chromium`, `edge`, `firefox` or `webkit`.
