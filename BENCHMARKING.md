# Testing performance and image quality

## Reproduce the frame budget example

Run `node examples/budget/serve.mjs` and open [the local preview](http://127.0.0.1:4176/). The same [scene](examples/budget/signal.scene) drives every run. It defines a 12-second loop with a target of 22 ms and a minimum scale of 0.7.

| Input | What to check |
| --- | --- |
| Live | Frame intervals come from the browser. A stable cadence below the target keeps the buffer at its original size. |
| Slow | Simulated 40 ms intervals cause the controller to step down to 70% after sustained misses. |
| Fast | Simulated 16 ms intervals let the controller recover in steps. Recovery is deliberately slower than reduction. |
| Pause or seek | The controller restores native resolution and the selected pose stays still. |

A 1,000 × 600 buffer has 600,000 pixels. At 70% in each dimension it has 294,000 pixels, a 51% reduction. This is the change in pixel count. Total frame time also includes animation, draw submission, geometry processing, resizing and presentation. A CPU-bound renderer can see little benefit from a smaller target.

## Automated checks

The controller tests feed fixed intervals to the same code used by the browser. They cover mixed workloads, cooldown, invalid input, recovery, separate scenes and floors between steps.

```sh
node --test test/frame-budget.test.mjs test/animation.test.mjs
ruby test/animation_test.rb
```

The optional browser verifier starts an ephemeral loopback server and closes it on completion. With Playwright installed locally, run the commands below from the repository root.

```sh
npm install --no-save --no-package-lock playwright
npx playwright install chromium
AFTERFRAME_BROWSER=chromium node examples/budget/verify-browser.mjs
```

On PowerShell, set `$env:AFTERFRAME_BROWSER = 'chromium'`, then run `node examples/budget/verify-browser.mjs`. Set `AFTERFRAME_PLAYWRIGHT_ROOT` to an existing project directory to reuse its Playwright installation. The accepted browser names are `chromium`, `edge`, `firefox` and `webkit`.

The Windows verification run covered Edge 159, Firefox 155 and Playwright WebKit 26.6. The checks start at 390 CSS pixels with reduced motion, compare paused and scrubbed pixels, force the minimum buffer width, observe recovery, pause at full size and resize to 320 and 1,280 pixels. These are desktop browser checks. The simulated intervals are inputs to the controller and cannot establish performance on a specific phone.

## Measure your own application

1. Fix the inputs, viewport, device pixel ratio, camera, timeline and power mode. Record the browser, GPU, operating system, display refresh rate and device temperature where available.
2. Compare a fixed-resolution target with the same target under the controller. Warm shaders and textures first. Alternate the order of runs and keep startup timings separate.
3. Collect median and p95 frame gaps, CPU submission time, draw count, target dimensions and each scale transition. Use asynchronous GPU timer queries if supported. Exclude disjoint timings and avoid synchronous readback during the run.
4. Inspect high-frequency edges and text in motion. Compare the final full-resolution poses at matching times. Verify resize, interruption, visibility changes, context recovery and reduced motion.
5. Repeat on physical devices under sustained load. A narrow desktop viewport or a CPU throttle can reproduce a layout or workload, while GPU bandwidth, thermal behavior and browser scheduling remain hardware-dependent.
