# Texture regions and octahedral directions

Use `DataTexture.updateRegion(x, y, width, height)` when a small part of an RGBA texture changes. For example, store a direction per texel and update the cells that moved.

## Write a texel

```js
import {DataTexture, encodeOctahedral, decodeOctahedral} from './src/engine/index.js';

const width = 128, height = 64;
const pixels = new Uint8Array(width * height * 4);
const directions = new DataTexture(pixels, width, height);
const uv = new Float32Array(2), unit = new Float32Array(3);

function setDirection(x, y, dx, dy, dz) {
  encodeOctahedral(dx, dy, dz, uv);
  const i = 4 * (y * width + x);
  pixels[i] = Math.round((uv[0] + 1) * 127.5);
  pixels[i + 1] = Math.round((uv[1] + 1) * 127.5);
  pixels[i + 3] = 255;
  directions.updateRegion(x, y, 1, 1);
  return decodeOctahedral(pixels[i] / 127.5 - 1, pixels[i + 1] / 127.5 - 1, unit);
}

setDirection(3, 2, 1, -2, 3);
```

- Write the backing array first. Coordinates are integer texels counted from the first column and row of the array. The rectangle must fit and have positive width and height. The method returns the texture and increments its version. Leave `needsUpdate` alone for a partial upload.
- Supply exactly `4 * width * height` components. The default `UnsignedByteType` accepts `Uint8Array` or `Uint8ClampedArray`. With `RGBAFormat` and `HalfFloatType`, use `Uint16Array` for half-float bit patterns or `Float32Array` for values converted during upload.
- Each renderer uploads the full image on first use. On the next bind it can upload one new rectangle directly from the original array. For multiple edits between draws, publish one enclosing rectangle. Skipping versions, setting `needsUpdate = true`, replacing storage, resizing or changing the GPU format triggers a full upload.
- Keep the default unpack alignment of 1, `flipY = false` and `premultiplyAlpha = false` for partial uploads. Enabled mipmaps regenerate after each upload. Dispose of the texture when finished.

## Sample a direction in GLSL

Both JavaScript helpers write into and return a reusable array, `Float32Array` or `Float64Array`. Encoding a finite nonzero direction with a finite sum of absolute components produces two signed coordinates in `[-1, 1]`. Decoding those coordinates produces a three-component unit vector. The example remaps the pair for byte storage, which adds quantization error.

Bind `directions` to a `ShaderMaterial` sampler uniform and include the following in the fragment shader. Keep the texture in its default data color space and use nearest filtering to avoid interpolating encoded directions across a fold.

```glsl
#include <octahedral>
uniform sampler2D directions;

vec3 directionAt(ivec2 cell) {
  vec2 stored = texelFetch(directions, cell, 0).rg;
  return afOctDecode(stored * 2.0 - 1.0);
}

vec2 directionUV(vec3 direction) {
  return afOctEncode(direction) * 0.5 + 0.5;
}
```

The GLSL helpers are also available as `ShaderChunk.octahedral`. Both APIs map +Z to the center of the square and −Z to its upper-right corner.

## Verify

Run `node --test test/texture-regions.test.mjs` from the repository root. For WebGL2 pixel readback, point `AFTERFRAME_PLAYWRIGHT_ROOT` at a project with Playwright installed and run `node --test test/texture-regions-browser.test.mjs`. Set `AFTERFRAME_BROWSER` to `chromium` (default), `edge`, `firefox` or `webkit`.
