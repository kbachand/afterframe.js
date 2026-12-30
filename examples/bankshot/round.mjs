export const radius = .24, halfPaddle = 1.04;
const limit = 4 - radius, contact = 3.5 - .2 - radius;
const clamp = (value, max) => Math.max(-max, Math.min(max, value));

// Game state lives on the x/z plane and never depends on a mesh or camera.
export function createRound() {
  const previous = {x: 0, z: contact, paddle: 0};
  const state = {...previous, previous, target: 0, direction: 0, lit: 0, returns: 0, finished: false};
  let vx = 2.85, vz = -7;

  // The speed cap and 120 Hz ticks permit at most one contact per axis.
  function travel(dt) {
    state.x += vx * dt;
    state.z += vz * dt;
    if (Math.abs(state.x) > limit) {
      state.x = Math.sign(state.x) * 2 * limit - state.x;
      vx = -vx;
    }
  }

  function step(dt) {
    if (state.finished) return;
    previous.x = state.x;
    previous.z = state.z;
    previous.paddle = state.paddle;
    const movement = state.direction ? state.direction * 11 * dt : clamp(state.target - state.paddle, 24 * dt);
    state.paddle = clamp(state.paddle + movement, 4 - halfPaddle);
    if (state.direction) state.target = state.paddle;
    // Split a tick at impact so the contact point determines both the
    // target and rebound, even if the ball crosses a side rail too.
    const impact = ((vz < 0 ? -limit : contact) - state.z) / vz;
    if (impact >= 0 && impact <= dt) {
      travel(impact);
      if (vz < 0) {
        vz = -vz;
        const pad = Math.floor((state.x + 4) / 1.6);
        state.lit |= 1 << pad;
        state.finished = state.lit === 31;
      } else {
        const paddle = previous.paddle + (state.paddle - previous.paddle) * impact / dt;
        const offset = state.x - paddle;
        if (Math.abs(offset) <= halfPaddle + radius * .5) {
          const speed = Math.min(13, 7.6 + .4 * ++state.returns);
          const angle = clamp(offset / halfPaddle, 1);
          vx = speed * Math.sin(angle);
          vz = -speed * Math.cos(angle);
        }
      }
      dt -= impact;
    }
    travel(dt);
    if (state.z > 4) state.finished = true;
  }
  return {state, step};
}
