# Orbit input under bursty pointer movement

[Run the comparison](bench.mjs) with Node.js from a checkout containing commit `70e28d2`. Install Playwright and Three.js 0.188.0 in a separate directory, set `AFTERFRAME_PLAYWRIGHT_ROOT` to that directory, and install its Chromium browser. Optionally point `AFTERFRAME_THREE_ROOT` at a different directory containing the Three.js installation. Set `AFTERFRAME_CHANNEL=msedge` to use installed Edge.

```sh
node benchmarks/orbit-input/bench.mjs
node benchmarks/orbit-input/bench.mjs --touch
```

The script serves local modules to an isolated browser using Playwright routes. It replays a 96-frame path on a 960 × 720 canvas with damping off. Every camera position and quaternion must match within 1e-7 at every frame. Each rate subdivides the same path into more events. Dispatch and controls work are timed together. The harness counts calls to `lookAt`, reads of `clientHeight`, wake signals and changes in a separate verification pass.

## Recorded CPU time

Median microseconds per simulated frame in desktop Edge 159.0.4402.78 on Windows. Each entry is the median of three browser runs, each with three warm-ups and 15 measured rounds in rotating order. The table uses the `always: false` case. Immediate controls update inside the event handler, with no redundant call at frame end. Frame input consumes the accumulated moves once just before drawing.

| Input | Moves per frame | Afterframe 70e28d2 | Three.js r188 | Afterframe frame input |
| --- | ---: | ---: | ---: | ---: |
| Mouse | 1 | 3.00 | 2.83 | 2.90 |
| Mouse | 4 | 10.42 | 10.58 | 5.05 |
| Mouse | 12 | 33.54 | 33.54 | 12.08 |
| Touch | 1 | 2.65 | 2.65 | 2.50 |
| Touch | 4 | 10.26 | 10.34 | 4.89 |
| Touch | 12 | 32.71 | 32.50 | 11.67 |

The single-move results are close. At 12 moves per frame the new path needed one camera solve and one height read. The script also reports the case where every host updates its controls at frame end, along with the 25th, 50th and 75th percentiles.

These synthetic pointer events measure a small part of the CPU workload. They do not measure GPU work, displayed frames, physical touch latency or device-wide performance.
