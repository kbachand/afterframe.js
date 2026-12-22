import {loadFrameBudget} from "./animation.mjs";

// No renderer, wall clock or device detection. The host supplies intervals
// only while it is drawing continuously and owns any render-target change.
export function createFrameBudget(budget) {
  const {frame_ms: target, min_scale: floor} = loadFrameBudget(budget);
  let scale = 1;
  let level = 0;
  let cooldownMs = 0;
  let healthyWindows = 0;
  let elapsedMs = 0;
  let frames = 0;
  let misses = 0;
  let early = 0;

  function clearWindow() {
    elapsedMs = frames = misses = early = 0;
  }

  function changeLevel(next) {
    // Index levels from native resolution so an off-grid floor such as .84
    // recovers to .90 and then 1, without floating point drift.
    level = next;
    scale = Math.max(floor, (10 - level) / 10);
    healthyWindows = 0;
    cooldownMs = 1000;
  }

  return {
    get scale() { return scale; },
    reset() {
      clearWindow();
      level = cooldownMs = healthyWindows = 0;
      scale = 1;
      return scale;
    },
    sample(intervalMs) {
      if (!Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs >= 250 || floor === 1) return scale;
      if (cooldownMs > 0) {
        cooldownMs -= intervalMs;
        return scale;
      }

      elapsedMs += intervalMs;
      frames++;
      if (intervalMs > target * 1.05) misses++;
      if (intervalMs <= target * 0.9) early++;
      if (elapsedMs < 600 || frames < 12) return scale;

      // Recover more cautiously than we shed load. One mixed window breaks
      // the streak, preventing back-to-back changes near the target cadence.
      if (scale > floor && misses >= frames * 0.6) {
        changeLevel(level + 1);
      } else if (level > 0 && early >= frames * 0.9 && misses <= frames * 0.05) {
        if (++healthyWindows === 3) changeLevel(level - 1);
      } else {
        healthyWindows = 0;
      }
      clearWindow();
      return scale;
    }
  };
}
