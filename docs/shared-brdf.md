# Sharing direct reflection across lights

A standard or physical material with a custom shader can set `sharedBRDF` when its direct reflection uses one surface per fragment. This can help a scene with several lights and overlapping, two-sided surfaces. The renderer calculates the view-side GGX masking factor and squared roughness terms once per fragment. It also bypasses the half vector, Fresnel and distribution calculations for a light behind that surface.

```js
const panel = new MeshPhysicalMaterial({ side: DoubleSide, roughness: 0.38 });
panel.onBeforeCompile = shader => {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <color_fragment>',
    '#include <color_fragment>\n diffuseColor.rgb *= vec3(0.9, 0.96, 1.0);'
  );
};
panel.sharedBRDF = true;
```

Set this flag only if all calls to the built-in `RE_Direct` use the same normal, view direction and roughness as the start of `lights_fragment_begin`. Keep the chunk's preparation code. Leave it off for extensions that perturb those inputs per light or replace the direct reflection function. Unmodified stock materials already select their own lighting optimizations.

The switch applies to direct reflection only. The directional loop still evaluates shadows and custom scattering on both sides, so a translucent extension can add backlighting before or after the built-in call. Light attenuation, texture filtering, indirect light, sheen, clearcoat and depth coverage keep their existing behavior. `boundedLights` is a separate opt-in for local light cutoff.

Changing `sharedBRDF` selects a cached variant without setting `needsUpdate`. As usual, replacing `onBeforeCompile` requires `needsUpdate = true`. Warm both variants before comparing GPU time. Use a fixed camera and pixel size, then check backlighting, grazing reflections and shadow edges against the original. On some GPUs divergent fragments cost more than the work they skip.
