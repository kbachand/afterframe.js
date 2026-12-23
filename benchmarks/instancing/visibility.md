# Panning across a large instance field

The [scene](visibility.mjs) places 3,840 machined collars on an 80 × 48 grid. Each indexed model has 240 triangles. The camera sees about one seventh of the field at a time. Submitting the whole field is cheap on the CPU but spends GPU time on invisible vertices.

## Results on one desktop

Edge 159.0.4402.78, Windows, GeForce GTX 1080 Ti, ANGLE D3D11. The [eight rounds](reference/edge-159-visibility.json) rotated the eight paths through every test position. Each entry is the median of the eight run medians, in milliseconds per render. Draw and triangle ranges come from five validation views.

| Renderer | Layout | Draws | Submitted triangles | CPU | GPU |
| --- | --- | ---: | ---: | ---: | ---: |
| Afterframe.js | Full batch | 1 | 921,600 | 0.0453 | 0.8682 |
| Three.js 0.188.0 | Full batch | 1 | 921,600 | 0.0572 | 1.0672 |
| Babylon.js 9.40.0 | Full batch | 1 | 921,600 | 0.1266 | 0.8379 |
| Afterframe.js | Separate 8 × 8 groups | 15–24 | 230,400–368,640 | 0.0813 | 0.5982 |
| Three.js | Separate 8 × 8 groups | 15–24 | 230,400–368,640 | 0.1078 | 0.5636 |
| Babylon.js | Separate 8 × 8 groups | 15–20 | 230,400–307,200 | 0.2200 | **0.4348** |
| Afterframe.js | Packed cells | 1 | 230,400 | 0.0687 | **0.4513** |
| Afterframe.js | Packed cells with boundary checks | 1 | 122,880–134,640 | 0.0884 | 0.4763 |

[Packed cells](../../docs/compact-cells.md) used **57.7% less GPU time than the Three.js full batch and 46.1% less than the Babylon.js full batch**. They led those two paths in all eight rounds. Most of that gain comes from skipping invisible geometry. Each engine can also cull manually grouped meshes. Against those groups the packed path used 19.9% less GPU time than Three.js and 3.8% more than Babylon.js. It led them in seven and two rounds respectively. The ordinary Afterframe groups in this table use separate instanced meshes with their default bounds, without the partitioner's oriented box test.

Boundary checks saved another 42–47% of submitted triangles at the five camera poses. More frequent changes to the visible set also meant more CPU work and matrix updates. The simpler packed view had the lower GPU median here. Try the refined view for a stationary camera or more expensive vertices. Keep the full batch if almost everything is visible and CPU time is scarce.

## Method

- All eight paths share indexed geometry, placement, vertex and fragment calculations, camera motion and a 960 × 480 WebGL 2 drawing buffer. A full batch uses one instanced mesh. Each grouped path has 60 groups of 64 copies. Babylon uses thin instances with a separate geometry per group to keep matrix buffers independent. Packed views start with the same single source batch. Each engine handles its own traversal and culling.
- Five distinct poses must match full-frame RGB checksums, coverage and raster state. Validation records actual WebGL instance counts. Readback and draw interception are disabled during timing. The summaries reject missing samples, disjoint captures, inconsistent GPUs or missing rounds.
- After warmup, 40 timer queries per run each cover four consecutive views moving a quarter unit per step. The camera advances through 160 frames. GPU time comes from elapsed queries divided by four. CPU time includes camera updates, visibility, packing and submission. It can include driver stalls. Setup, readback and loading are excluded. Different engine pages share a physical GPU whose clocks vary. No frame rate or mobile performance is inferred from these times.

## Reproduce

From this directory, use the [external dependency setup](README.md#repeat-the-benchmark). Only the measurement requires the browser and engine dependencies. The second command verifies the recorded data and prints the per-round GPU medians.

```sh
node bench.mjs --source ../../src --measure --visibility --runs 8 --gpu 40 --out results/visibility.json
node visibility-summary.mjs reference/edge-159-visibility.json
node visibility-summary.mjs results/visibility.json
```
