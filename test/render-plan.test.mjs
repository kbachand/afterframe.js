import test from "node:test";
import assert from "node:assert/strict";
import {createRenderPlan} from "../src/render-plan.mjs";

test("orders dependencies and draws ready passes in declaration order", () => {
  const calls = [];
  const draw = name => frame => calls.push([name, frame]);
  const plan = createRenderPlan([
    {name: "composite", after: ["geometry", "light"], draw: draw("composite")},
    {name: "background", draw: draw("background")},
    {name: "geometry", after: ["light"], draw: draw("geometry")},
    {name: "light", draw: draw("light")},
    {name: "present", after: ["composite"], draw: draw("present")}
  ]);
  const frame = {timestamp: 250};

  assert.equal(plan.execute(frame), 5);
  assert.deepEqual(calls.map(([name]) => name), ["background", "light", "geometry", "composite", "present"]);
  assert(calls.every(([, input]) => input === frame));
});

test("rejects invalid and cyclic passes before drawing anything", () => {
  const draw = () => assert.fail("invalid plan drew a frame");
  assert.throws(() => createRenderPlan(null), /array of render passes/);
  assert.throws(() => createRenderPlan([{name: "sources"}]), /draw function/);
  assert.throws(() => createRenderPlan([{name: "a", draw}, {name: "a", draw}]), /Duplicate render pass a/);
  assert.throws(() => createRenderPlan([{name: "a", after: "b", draw}]), /must be an array/);
  assert.throws(() => createRenderPlan([{name: "a", after: Array(1), draw}]), /must be strings/);
  assert.throws(() => createRenderPlan([{name: "a", cacheKey: 0, draw}]), /must be a function/);
  assert.throws(() => createRenderPlan([{name: "a", after: ["b"], draw}]), /unknown pass b/);
  assert.throws(() => createRenderPlan([{name: "a", after: ["a"], draw}]), /cycle/);
  assert.throws(() => createRenderPlan([{name: "a", after: ["b"], draw}, {name: "b", after: ["a"], draw}]), /cycle/);
});

test("caches a persistent output until its key changes or it is invalidated", () => {
  const calls = [];
  const plan = createRenderPlan([
    {name: "shadow", cacheKey: frame => frame.light, draw: () => calls.push("shadow")},
    {name: "present", after: ["shadow"], draw: () => calls.push("present")}
  ]);

  assert.equal(plan.execute({light: 0}), 2);
  assert.equal(plan.execute({light: 0}), 1);
  assert.equal(plan.execute({light: 1}), 2);
  assert.equal(plan.execute({light: 1}), 1);
  plan.invalidate();
  assert.equal(plan.execute({light: 1}), 2);
  assert.deepEqual(calls, ["shadow", "present", "present", "shadow", "present", "present", "shadow", "present"]);
});

test("propagates a completed upstream revision through cached dependents", () => {
  const counts = {shadow: 0, reflection: 0, composite: 0, overlay: 0};
  const plan = createRenderPlan([
    {name: "shadow", cacheKey: frame => frame.light, draw: () => counts.shadow++},
    {name: "reflection", after: ["shadow"], cacheKey: () => null, draw: () => counts.reflection++},
    {name: "composite", after: ["reflection"], cacheKey: () => false, draw: () => counts.composite++},
    {name: "overlay", cacheKey: () => true, draw: () => counts.overlay++}
  ]);

  assert.equal(plan.execute({light: "dawn"}), 4);
  assert.equal(plan.execute({light: "dawn"}), 0);
  assert.equal(plan.execute({light: "noon"}), 3);
  assert.equal(plan.execute({light: "noon"}), 0);
  assert.equal(plan.execute({}), 3);
  assert.equal(plan.execute({}), 3);
  assert.deepEqual(counts, {shadow: 4, reflection: 4, composite: 4, overlay: 1});
});

test("retries a failed draw even if the caller returns to the previously cached key", () => {
  const attempts = [];
  const plan = createRenderPlan([
    {name: "input", cacheKey: () => true, draw: () => attempts.push("input")},
    {
      name: "shadow", after: ["input"], cacheKey: frame => frame.light,
      draw(frame) {
        attempts.push(`shadow ${frame.light}`);
        if (frame.fail) throw new Error("draw failed after binding a new shadow map");
      }
    },
    {name: "reflection", after: ["shadow"], cacheKey: () => true, draw: () => attempts.push("reflection")}
  ]);

  assert.equal(plan.execute({light: "dawn"}), 3);
  assert.throws(() => plan.execute({light: "noon", fail: true}), /draw failed/);
  assert.equal(plan.execute({light: "dawn"}), 2);
  assert.equal(plan.execute({light: "dawn"}), 0);
  assert.deepEqual(attempts, ["input", "shadow dawn", "reflection", "shadow noon", "shadow dawn", "reflection"]);
});

test("invalidation during a draw prevents reusing work from that execution", () => {
  const plan = createRenderPlan([
    {name: "first", cacheKey: () => 0, draw: () => {}},
    {name: "second", cacheKey: () => 0, draw: frame => { if (frame.resize) plan.invalidate(); }},
    {name: "third", cacheKey: () => 0, draw: () => {}}
  ]);

  assert.equal(plan.execute({resize: true}), 3);
  assert.equal(plan.execute({resize: false}), 3);
  assert.equal(plan.execute({resize: false}), 0);
});

test("rejects reentrant and asynchronous draws", () => {
  const reentrant = createRenderPlan([{name: "recursive", draw: frame => reentrant.execute(frame)}]);
  assert.throws(() => reentrant.execute({}), /inside a pass/);
  const asynchronous = createRenderPlan([{name: "later", draw: () => Promise.resolve()}]);
  assert.throws(() => asynchronous.execute({}), /must draw synchronously/);
});
