# Test rendering and measure performance

Run the [matched WebGL 2 scene comparison](benchmarks/three-scenes/README.md) to compare Afterframe with Three.js on the same browser and GPU. It checks image and draw parity before measuring retained, moving and instanced scenes.

For [spatial visibility](docs/instance-cells.md), check the full image and the number of submitted triangles across camera views. For [independent instance groups](benchmarks/instance-runs/README.md), compare CPU, GPU and draw order. The [single-batch control](benchmarks/instancing/README.md) measures an already consolidated workload.

## Interactive charts

Run `node benchmarks/charts/bench.mjs` for the [CPU comparisons and methodology](benchmarks/charts/README.md). The benchmark checks the reduced paths against a full scan and the updated field against a fresh mesh before measuring them. It excludes browser layout and GPU execution.

The [Spectrum atlas](docs/charts.md) has an optional browser test. Install Playwright and its browser as described below. Set `AFTERFRAME_PLAYWRIGHT_ROOT` to the absolute directory containing the Playwright installation. Then run `node --test test/spectrum-browser.test.mjs`. Select a browser with `AFTERFRAME_BROWSER` (`chromium` by default, or `edge`, `firefox`, `webkit`). The first pass needs WebGL 2. A second pass checks interaction without WebGL. Without the root variable, the regular test run does not attempt to launch browsers.

## Verify Penumbra

Run `node examples/penumbra/serve.mjs` and open [Penumbra](http://127.0.0.1:4174/) to inspect the scene interactively. The [browser verifier](examples/penumbra/verify-browser.mjs) starts its own temporary loopback server and closes it on completion.

From the repository root, use Node.js and Playwright. Playwright is only needed for browser verification.

```sh
npm install --no-save --no-package-lock playwright
npx playwright install chromium
AFTERFRAME_BROWSER=chromium node examples/penumbra/verify-browser.mjs
```

On PowerShell, use the following commands after installing the browser.

```powershell
$env:AFTERFRAME_BROWSER = "chromium"
node examples/penumbra/verify-browser.mjs
```

| Environment variable | Purpose |
| --- | --- |
| `AFTERFRAME_BROWSER` | Choose `chromium`, `firefox`, `webkit` or the default `edge`. Edge uses an installed Microsoft Edge browser. |
| `AFTERFRAME_PLAYWRIGHT_ROOT` | Reuse Playwright installed in another project directory |
| `AFTERFRAME_OUTPUT` | Set the capture directory, which defaults to `tmp/penumbra` |

**Edge 159, Firefox 155 and Playwright WebKit 26.6 passed the Penumbra verifier.** It starts with reduced motion, captures the drawing buffer at 0, 15,500 and 24,600 milliseconds, and checks that seeking back to zero reproduces the same image within that run. It then checks playback, pause, resize to a 390 × 844 CSS viewport, browser errors and WebGL error state.

These desktop checks cover behavior and rendering. They establish neither a frame rate nor a device ranking. Capturing PNGs forces readback, so collect timing data in a separate run without the verifier.

## Reproduce the frame budget example

Run `node examples/budget/serve.mjs` and open [the budget demo](http://127.0.0.1:4176/). The [12-second timeline](examples/budget/signal.scene) targets 22 ms with a minimum scale of 0.7.

| Input | Expected behavior |
| --- | --- |
| Live | The controller samples actual browser frame intervals. |
| Slow | Simulated 40 ms intervals cause a stepwise reduction to 70% after sustained misses. |
| Fast | Simulated 16 ms intervals let the controller recover more gradually. |
| Pause or seek | The controller restores full resolution and holds the selected pose. |

At 70% on each axis, a 1,000 × 600 buffer becomes 700 × 420. That reduces pixel count from 600,000 to 294,000, a 51% saving. Geometry, CPU submission and resize costs can still dominate frame time.

With the same Playwright setup, run `node examples/budget/verify-browser.mjs` to exercise simulated load, recovery, pause, seeking and resize.

## Run the source tests

The JavaScript suite runs with Node.js alone. Use `npm test` or the command below. Continuous integration uses Node.js 24.

```sh
node --test test/*.test.mjs
```

A separate job tests the optional Ruby compilers with Ruby 3.3 and Minitest. You can run the same tests from the checkout.

```sh
ruby -e 'Dir["test/*_test.rb"].sort.each { |file| require_relative file }'
```

With both toolchains installed, set `AFTERFRAME_COMPARE_RUBY=1` and run `node --test test/cli.test.mjs` to compare the parsed outputs of both command lines.

## Measure an application

1. Fix the scene inputs, shader features, viewport, device pixel ratio, camera and timeline. Record browser, operating system, GPU, display refresh rate and power mode.
2. Record first-frame cost separately from steady playback. Warm up the same resources, then alternate fixed-resolution and adaptive runs with the same [fitted starting dimensions](CAPABILITIES.md).
3. Collect median and p95 frame gaps, CPU submission time, draw count, buffer dimensions and scale transitions. If asynchronous GPU timing is available, exclude disjoint samples and keep GPU timings separate from CPU submission.
4. Inspect fine edges in motion and compare stills at matching timestamps and full resolution. Test resize, context recovery, reduced motion and visibility changes.
5. Repeat under sustained load on physical devices. Record thermal conditions where available. Narrow desktop windows test layout. Hardware bandwidth, scheduling and heat require testing on the target device.

## Compare scene graph work

- [Scene transforms](benchmarks/transforms/README.md) checks all world matrices against a second implementation, then measures graph construction and updates on the CPU. It includes both mostly idle and fully moving hierarchies.
- [Matched instancing](benchmarks/instancing/README.md) checks two rendered poses, triangles, depth and culling settings, uploads and draw counts before collecting browser frame samples. It holds the shaders constant. The result measures the cost of driving that workload and says little about built-in material quality.

Both benchmarks use optional reference builds installed outside this repository. No reference package is loaded by the engine, browser demos or ordinary tests. See each folder for raw data, machine details and reproduction instructions.
