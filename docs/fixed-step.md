# Fixed simulation ticks for games

[Bankshot](../examples/bankshot/) is a tabletop game rendered with the Afterframe scene graph. Serve the repository root and open [the game](http://127.0.0.1:8000/examples/bankshot/). Press **Serve**. Drag horizontally or use the arrow keys to return the ball. The edges of the paddle send the ball farther sideways. Turn all five targets orange in one rally.

The [round](../examples/bankshot/round.mjs) advances at 120 Hz. A display drawing at 60 fps usually presents two simulation ticks together. A faster display can draw between ticks. The [table](../examples/bankshot/table.mjs) interpolates the ball, the paddle and their contact shadows using the same fraction. The game waits for input before starting and stops on pause, a hidden page or graphics loss.

## Connect the clock

The [clock](../src/fixed-step.mjs) takes timestamps in milliseconds and exposes a fixed time interval in **seconds**. Keep previous and current positions in simulation state, then render once after the loop.

```js
import {createFixedStepClock} from './src/fixed-step.mjs';

const clock = createFixedStepClock({hz: 120, maxSteps: 8});
let previous = 0, position = 0, velocity = 2;

function draw(now) {
  const count = clock.advance(now);
  for (let i = 0; i < count; i++) {
    previous = position;
    position += velocity * clock.stepSeconds;
  }
  mesh.position.x = previous + (position - previous) * clock.alpha;
  renderer.render(scene, camera);
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
```

Interpolation displays the last two simulated poses with up to one tick of delay. Keep collisions and scoring in the tick loop. Set both poses together after a teleport. For rotations, interpolate quaternions along the shortest arc.

## Timing contract

| Member | Behavior |
| --- | --- |
| `hz` | Integer ticks per second, 1–1000. Default 60. |
| `maxSteps` | Maximum ticks to run per presentation, 1–256. Default 8. |
| `advance(timestampMs)` | Returns an integer tick count. The first call anchors the clock and returns zero. Repeated, regressing and nonfinite timestamps leave state unchanged. |
| `stepSeconds` | Constant duration of one tick, equal to `1 / hz`. |
| `alpha` | Fraction of a tick left over, from zero up to but excluding one. |
| `droppedSteps` | Total whole ticks discarded since reset. |
| `pause()`, `resume()` | Preserve the current fraction and discard the time anchor. The first timestamp on resumption sets a fresh anchor. |
| `reset()` | Clear timing state and resume. Reset game state separately. |

With Bankshot's settings, a 250 ms stall from a whole tick boundary represents 30 ticks. The game runs eight and discards 22. This bounds CPU work and leaves no backlog. Simulation time falls behind wall time during a stall. Games requiring a shared authoritative clock need a separate synchronization policy.

The clock schedules no frames and creates no per-frame records. The host can use [the frame scheduler](../src/scheduler.mjs) to stop drawing when paused. For seekable animation sampled directly from a timeline, use that timeline's playhead or the [visual clock](../src/visual-clock.mjs).

## Reproduce the checks

Run `node --test test/fixed-step.test.mjs`. The test supplies the same tick inputs across seven simulated presentation rates from 24 to 240 fps, then checks the resulting state. It also covers a winning replay, a missed return, hidden time and bounded catch-up. These checks exercise timing and gameplay logic independently of actual display throughput.
