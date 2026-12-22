import test from "node:test";
import assert from "node:assert/strict";
import {createFrameBudget} from "../src/frame-budget.mjs";
import {TimelineError} from "../src/animation.mjs";

const policy = {frame_ms: 24, min_scale: 0.8};

function feed(controller, count, interval) {
  for (let i = 0; i < count; i++) controller.sample(interval);
  return controller.scale;
}

test("requires sustained missed deadlines and honors cooldown at each level", () => {
  const controller = createFrameBudget(policy);
  assert.equal(feed(controller, 19, 30), 1);
  assert.equal(controller.sample(30), 0.9);
  assert.equal(feed(controller, 20, 50), 0.9); // cooldown
  assert.equal(feed(controller, 11, 90), 0.9); // over 600 ms, fewer than 12 samples
  assert.equal(controller.sample(90), 0.8);
  assert.equal(feed(controller, 1000, 30), 0.8);
});

test("isolated stalls, invalid samples, mixed windows and cadence jitter do not lower resolution", () => {
  const controller = createFrameBudget(policy);
  for (const invalid of [undefined, null, "32", NaN, Infinity, -1, 0, 250, 8000]) {
    assert.equal(feed(controller, 100, invalid), 1);
  }
  for (let i = 0; i < 10; i++) {
    feed(controller, 10, 30);
    assert.equal(feed(controller, 15, 20), 1); // 40% misses
  }
  assert.equal(feed(controller, 120, 25), 1);
  for (const fps of [60, 90, 120, 144]) {
    assert.equal(feed(controller, fps * 5, 1000 / fps), 1);
  }
});

test("recovers after three consecutive healthy windows and only one step at a time", () => {
  const controller = createFrameBudget({...policy, min_scale: 0.84});
  assert.equal(feed(controller, 44, 50), 0.84); // 12 slow, 20 cooldown, 12 slow
  assert.equal(feed(controller, 50 + 60, 20), 0.84);
  assert.equal(feed(controller, 25, 24), 0.84); // interrupt recovery
  assert.equal(feed(controller, 89, 20), 0.84);
  assert.equal(controller.sample(20), 0.9);
  assert.equal(feed(controller, 50 + 90, 20), 1);
  assert.equal(feed(controller, 300, 20), 1);
});

test("reset clears partial windows, cooldown and scale without affecting another scene", () => {
  const first = createFrameBudget(policy);
  const second = createFrameBudget(policy);
  feed(first, 19, 30);
  assert.equal(first.reset(), 1);
  assert.equal(feed(first, 19, 30), 1);
  assert.equal(first.sample(30), 0.9);
  assert.equal(second.scale, 1);
  assert.equal(first.reset(), 1);
  assert.equal(first.scale, 1);
  assert.equal(feed(first, 20, 30), 0.9);
});

test("validates direct inputs, snapshots settings and respects extreme bounds", () => {
  for (const invalid of [null, {}, {...policy, frame_ms: 0}, {...policy, min_scale: 0.4}, {...policy, unit: "ms"}]) {
    assert.throws(() => createFrameBudget(invalid), TimelineError);
  }
  const input = {frame_ms: 8, min_scale: 0.5};
  const controller = createFrameBudget(input);
  input.frame_ms = 100;
  input.min_scale = 1;
  assert.equal(feed(controller, 1000, 16), 0.5);
  assert.equal(feed(createFrameBudget(input), 1000, 200), 1);
});
