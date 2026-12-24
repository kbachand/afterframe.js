# Charting with Afterframe.js

[Open Spectrum atlas on the local example server](http://127.0.0.1:8000/examples/spectrum/) · [Source](../examples/spectrum/) · [CPU measurements](../benchmarks/charts/README.md)

![A lit frequency surface and the selected row as a vector trace](images/spectrum-atlas.png)

Start the [example server](../README.md#try-the-rangefinder) at the repository root. The atlas contains 201 frequencies at each of 121 times. Each point is a synthetic percentage. No sensor, account or network feed is required.

Move the frequency slider to probe an exact sample. Scrub the time slider to replace the entire cross section. An illuminated line traces the same row through the surface, including parts normally hidden by a nearer ridge. Drag horizontally to rotate the camera. **Play scan** advances through the recorded rows at 25 steps per second. The data covers 60 simulated seconds, so the scan is accelerated. The viewer pauses rendering in background tabs and offscreen. Without WebGL 2 the SVG trace and both sample controls still work.

## A responsive trend in a few lines

```html
<svg id="plot" width="100%" height="180" role="img" aria-label="Signal, 12 to 83 percent"></svg>
<label>Sample <input id="probe" type="range" min="0" max="5" value="2"></label>
<output id="reading" for="probe"></output>
<script type="module">
  import {createSeriesChart, mountSeriesChart} from './src/engine/index.js';

  const series = createSeriesChart([12, 43, 36, 83, 49, 23], {domain: [0, 100]});
  const plot = mountSeriesChart(document.querySelector('#plot'), series, {mode: 'heat'});
  const probe = document.querySelector('#probe');
  const inspect = () => {
    document.querySelector('#reading').value = series.read(probe.valueAsNumber).value + '%';
  };
  probe.addEventListener('input', inspect);
  inspect();
</script>
```

The vertical domain defaults to the data range including zero, with `[0, 1]` for an all-zero series. Set a fixed domain for comparable windows. Values beyond it are clipped visually. A fiber retains the original numeric value alongside a two-component vector for the cursor.

| Operation | Result |
| --- | --- |
| `series.read(i)` | Exact sample at the integer index. Returns a reused record with `index`, `value` and a normalized Float32 `position` measured from the top left. Copy it if you need a snapshot. |
| `series.at(ratio)` | Nearest original sample at a horizontal fraction clamped to 0…1. Runs independently of visual reduction. |
| `series.update(i, value)` | Update one value and its index ancestors. Returns false for an unchanged sample. |
| `series.replace(values)` | Validate and replace a same-length window using a reusable staging buffer. A bad value leaves the previous window intact. |
| `series.geometry(width)` | Cached `line` and `area` paths for a 1000 × 100 viewBox, displayed `indices` and `xy` coordinates, and the current `low` and `high`. Treat these arrays as read-only. |
| `plot.setMode('trend')` | Switch between `trend` and `heat` without remounting the SVG. |
| `plot.invalidate()` | Coalesce edits into one browser frame. Use `plot.draw()` for immediate output. |
| `plot.dispose()` then `series.dispose()` | Stop observation, restore the original SVG children and release the sample buffers and fiber. Disconnect your own event handlers too. |

```js
if (series.update(4, 72)) plot.invalidate();
if (series.replace([10, 35, 64, 21, 29, 30])) plot.invalidate();
```

Use equally spaced, finite numeric samples, from one to 4,194,304 per series. For a different window length, create a new series. Split missing intervals into separate traces or explicitly bin irregular times before drawing. A gap in measurements is different from a measured zero. Label real units and provide keyboard access and a text alternative in the host.

For complete data, a slope-limited cubic joins the samples without adding local peaks. For dense data, an extrema tree stores the original indices of each low and high. A viewport of W CSS pixels displays at most 2W + 2 points in source order, joined by straight segments. The chart spends linear time and storage building that index. Single edits take logarithmic time. Subsequent geometry queries at the same resolution reuse the result until the data changes. A raw scan can be cheaper for a one-off plot.

The browser adapter needs an SVG with CSS dimensions and ResizeObserver. Configure `ink`, a low-to-high array of CSS colors in `palette`, and `markers`. Set `--chart-surface` to match the background around markers. Heat color encodes vertical value. Fine curves inside small zero-based positive series show fractions of the same envelope. They do not represent additional readings.

## A 3D chart that keeps its mesh

```js
import {createHeightField, DoubleSide, Line, LineBasicMaterial,
        Mesh, MeshStandardMaterial} from './src/engine/index.js';

const field = createHeightField({
  columns: 3, rows: 2, values: [15, 48, 20, 24, 90, 40],
  domain: [0, 100], width: 6, depth: 3, height: 2, gridStep: 1
});
const surface = new Mesh(field.geometry, new MeshStandardMaterial({
  vertexColors: true, side: DoubleSide, polygonOffset: true,
  polygonOffsetFactor: 1, polygonOffsetUnits: 1
}));
const grid = new Line(field.grid, new LineBasicMaterial({
  color: 0xbcefff, transparent: true, opacity: .25, depthWrite: false
}));
scene.add(surface, grid); // Use a lit scene with an AfterframeRenderer.
if (field.update([15, 48, 20, 24, 93, 40])) renderer.render(scene, camera);
const peak = field.point(1, 1);
const reading = field.valueAt(1, 1); // 93
```

The domain defaults to `[0, 1]`. The centered plane spans X and Z. The first sample sits at negative X and negative Z. Columns advance toward positive X. Rows advance toward positive Z. The row-major array must contain at least two rows and two columns. Heights clamp to the chosen domain and scale along positive Y. Supply a low-to-high `colors` array of 24-bit sRGB numbers or six-digit hex strings. Interpolation uses linear RGB. Lighting changes the perceived color, so use `valueAt` for precise measurements.

A surface update validates the full window, refreshes the affected vertex range and neighboring normals, and updates bounds. The optional wire grid shares the position attribute. Set `gridStep` above one to draw fewer strips, or zero to omit the grid. Pass a reusable Vector3 as the third argument to `point` when probing in a loop. Remove the objects from your scene, dispose their materials and call `field.dispose()` when finished.

The [example](../examples/spectrum/main.mjs) reuses the mesh across cursor and row changes. Carbon Fiber monitors active scans and can adjust render scale within limits. A static view has no continuous rendering loop. The [browser test](../test/spectrum-browser.test.mjs) measures draw calls and WebGL buffer creation during interaction, then checks the fallback with WebGL disabled.
