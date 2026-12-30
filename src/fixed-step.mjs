// The host owns simulation state. Return a count so callers can use their
// existing update loop, with no per-frame objects or callback bindings.
export function createFixedStepClock({hz = 60, maxSteps = 8} = {}) {
  if (!Number.isInteger(hz) || hz < 1 || hz > 1000) {
    throw new RangeError('Expected an integer rate from 1 to 1000 Hz');
  }
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 256) {
    throw new RangeError('Expected a step limit from 1 to 256');
  }
  let last = null, paused = false, phase = 0, dropped = 0;

  return {
    get stepSeconds() { return 1 / hz; },
    get alpha() { return phase; },
    get droppedSteps() { return dropped; },
    advance(timestampMs) {
      if (paused || !Number.isFinite(timestampMs)) return 0;
      if (last === null) {
        last = timestampMs;
        return 0;
      }
      if (timestampMs <= last) return 0;
      const total = phase + (timestampMs - last) * hz / 1000;
      if (total > Number.MAX_SAFE_INTEGER) return 0;
      last = timestampMs;
      // Absorb rounding at exact tick boundaries, e.g. 1000 / 60 ms.
      const due = Math.floor(total + 1e-9);
      phase = Math.max(0, total - due);
      if (due <= maxSteps) return due;
      dropped += due - maxSteps;
      return maxSteps;
    },
    pause() {
      paused = true;
      last = null;
    },
    resume() {
      paused = false;
    },
    reset() {
      last = null;
      paused = false;
      phase = dropped = 0;
    }
  };
}
