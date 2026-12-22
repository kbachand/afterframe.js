// The injected frame source follows requestAnimationFrame's asynchronous
// contract. Scene and policy callbacks are synchronous.
export function createFrameScheduler({ requestFrame, cancelFrame, draw, shouldContinue = () => false }) {
  let queued = null;
  let pending = false;
  let drawing = false;
  let suspended = false;
  let disposed = false;

  function schedule() {
    if (!pending || queued || drawing || suspended || disposed) return;

    const frame = {};
    queued = frame;
    try {
      frame.handle = requestFrame(timestamp => run(frame, timestamp));
    } catch (error) {
      queued = null;
      throw error;
    }
  }

  function cancel() {
    if (!queued) return;
    const { handle } = queued;
    queued = null;
    cancelFrame(handle);
  }

  function run(frame, timestamp) {
    if (queued !== frame) return;
    queued = null;
    pending = false;
    drawing = true;

    try {
      draw(timestamp);
      if (!disposed && shouldContinue()) pending = true;
    } finally {
      drawing = false;
      schedule();
    }
  }

  return {
    invalidate() {
      if (disposed) return;
      pending = true;
      schedule();
    },
    suspend() {
      if (disposed) return;
      suspended = true;
      cancel();
    },
    resume() {
      if (disposed) return;
      suspended = false;
      schedule();
    },
    dispose() {
      disposed = true;
      pending = false;
      cancel();
    }
  };
}
