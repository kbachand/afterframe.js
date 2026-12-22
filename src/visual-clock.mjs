// Presentation time follows healthy frame intervals and limits the shift
// visible in a single frame after the renderer or browser has stalled.
export function createVisualClock({ maxStepMs = 50 } = {}) {
  if (!Number.isFinite(maxStepMs) || maxStepMs <= 0) {
    throw new RangeError('Visual clock maxStepMs must be a positive finite number');
  }

  let lastTimestamp = null;
  let elapsedMs = 0;
  let paused = false;

  return {
    get elapsedMs() { return elapsedMs; },
    advance(timestampMs) {
      if (paused || !Number.isFinite(timestampMs)) return elapsedMs;
      if (lastTimestamp !== null) {
        if (timestampMs <= lastTimestamp) return elapsedMs;
        elapsedMs += Math.min(timestampMs - lastTimestamp, maxStepMs);
      }
      lastTimestamp = timestampMs;
      return elapsedMs;
    },
    pause() {
      paused = true;
      lastTimestamp = null;
    },
    resume() {
      paused = false;
    },
    reset() {
      elapsedMs = 0;
      lastTimestamp = null;
      paused = false;
    }
  };
}
