# Afterframe.js

Afterframe.js is a browser rendering toolkit and a small declarative scene language. Author animation tracks, set a frame budget, and decide when a render pass can be skipped. Ruby compiles the scene to portable JSON. The browser runtime uses native ES modules and has no third-party dependencies.

Bring your own Canvas 2D, WebGL 2, WebGPU or Three.js renderer. The application decides what to draw. Use Afterframe for a product viewer, interactive typography, a data visualization or a generative art piece.

## Try the interactive demo

With Git, Ruby and Node.js on your path, run the following commands.

```sh
git clone https://github.com/kbachand/afterframe.js.git
cd afterframe.js
node examples/budget/serve.mjs
```

Open [the frame budget demo](http://127.0.0.1:4176/). Press **Play** if playback is paused. Choose **Slow** and watch the drawing buffer shrink, then select **Fast** and watch it recover. Pause or drag the time slider to inspect the full-resolution result. **Live** measures the intervals between real frames. The other modes supply simulated intervals without slowing the animation clock.

## Author a scene

Save this as `pulse.scene`. The two keys define a smooth change in radius over 1.8 seconds. The budget lets the host reduce the resolution of a selected buffer if the renderer repeatedly misses a 24 ms target.

```text
scene pulse version 2
duration 1800
budget frame 24 min-scale 0.8
key radius 0 6 smooth
key radius 1800 56 linear
```

```sh
ruby bin/compile-timeline pulse.scene > pulse.json
```

Serve the JSON and the `src` directory with your app. In a JavaScript module, read the timeline and create one controller per independently sized target.

```js
import { loadTimeline } from "./src/animation.mjs";
import { createFrameBudget } from "./src/frame-budget.mjs";

const response = await fetch("./pulse.json");
if (!response.ok) throw new Error("Could not load pulse.json");
const timeline = loadTimeline(await response.json());
const budget = timeline.budget && createFrameBudget(timeline.budget);
const values = {};
timeline.sample(900, values);  // values.radius is 31
```

Sample the timeline at the desired playback time. While drawing continuously, call `budget.sample(intervalMs)` if a budget is present. Multiply the original width and height by the returned scale. Call `budget.reset()` to restore full resolution. The [complete example](examples/budget/demo.mjs) shows resize, seeking, pause, visibility changes and reduced motion.

## Documentation

| Guide | What you can build |
| --- | --- |
| [Getting started](GETTING_STARTED.md) | A Canvas 2D animation, a Rails integration and a conditional pass |
| [Scene language](FORMAT.md) | Version 2 timelines, frame budgets, easing, surface identifiers and version 1 pass policies |
| [Adaptive resolution](FRAME_BUDGET.md) | A controller that responds to sustained load and restores detail after recovery |
| [Architecture](ARCHITECTURE.md) | Frame scheduling, visual clocks, pass dependencies, GPU resources and context recovery |
| [Performance and testing](BENCHMARKING.md) | Reproducible checks and a method for measuring your own renderer |
| [Security](SECURITY.md) | Input validation and resource ownership |

The [WebGPU example](examples/webgpu/) runs with `node examples/webgpu/serve.mjs` at [localhost:4175](http://127.0.0.1:4175/). It feeds a compute result directly into a render pass.

## Test from source

Use Node.js 24 and Ruby with Minitest. Run the browser checks separately as described in the [test guide](BENCHMARKING.md).

```sh
node --test test/*.test.mjs
ruby test/compiler_test.rb
ruby test/cli_test.rb
ruby test/animation_test.rb
```

Released under the [MIT License](LICENSE).
