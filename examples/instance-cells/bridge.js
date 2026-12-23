// Dimensions are in harbor units. Both paths receive the same, deterministic
// geometry. The crossing is complete even when the camera is below the deck.
export function buildCrossing({box, beam}) {
  const limestone = 0xd7ccbb, concrete = 0x928b83, granite = 0x595960;
  const steel = 0xaaa69f, edge = 0xd7d5cc, web = 0x66717a, joint = 0x414c58;
  const bronze = 0xb77c45, brass = 0xe1b777, charcoal = 0x343b45;
  const amber = 0xffb254, pearl = 0xffdda1;
  const sides = [-1, 1], tower = 2.8, span = 2 * tower, length = 2 * span;
  const deck = .68, seat = 2.699, rail = .302, anchorage = 5.39;

  // Two narrow walks, a raised curb and a recessed box girder. The Warren
  // diagonals meet the transverse beams at every second panel junction.
  box(0, .652, 0, length, .056, .66, 0x52565a);
  box(0, .605, 0, length, .036, .506, web);
  box(0, .516, 0, length, .027, .434, joint);
  for (let i = -35; i < 35; i++) box((i + .5) * .16, .682, 0, .084, .002, .008, 0xe0c28e);
  for (let i = -14; i <= 14; i++) {
    box(i * .4, .558, 0, .026, .094, .513, 0x495767);
  }
  for (const s of sides) {
    const z = rail * s;
    box(0, .682, .214 * s, length, .002, .007, 0xd2d4ce);
    box(0, .696, .273 * s, length, .030, .094, concrete);
    box(0, .700, .233 * s, length - .008, .036, .013, limestone);
    box(0, .643, .334 * s, length - .005, .043, .012, steel);
    box(0, .622, .341 * s, length, .009, .007, bronze);
    box(0, .604, .284 * s, length, .030, .038, 0x889099);
    box(0, .504, .284 * s, length, .024, .035, steel);
    box(0, .762, z, length, .011, .011, edge);
    box(0, .736, z, length, .005, .007, web);
    for (let k = -28; k < 28; k++) {
      const x = k * .2, mid = x + .1;
      beam([x, .592, .283*s], [mid, .512, .283*s], .012, web);
      beam([mid, .512, .283*s], [x + .2, .592, .283*s], .012, web);
      box(x, .557, .284*s, .009, .084, .013, 0x75818c);
      box(x, .735, z, .009, .050, .010, steel);
      // Recessed pools of light between the expansion joints.
      if (k % 2 === 0) {
        box(mid, .635, .344*s, .126, .010, .007, 0x7c5639);
        box(mid, .635, .349*s, .105, .008, .004, amber, true);
      }
    }
    // Stagger the two rows so the far lamps are visible from the quay.
    for (let i = -8; i < 8; i++) {
      const x = (i + (s === 1 ? .23 : .73)) * .70;
      box(x, .821, .263*s, .009, .219, .009, charcoal);
      beam([x, .925, .263*s], [x, .958, .207*s], .009, steel);
      box(x, .956, .187*s, .030, .012, .062, charcoal);
      box(x, .946, .185*s, .036, .011, .061, pearl, true);
    }
  }

  // A pair of shallow arch ribs connects the legs above each traffic lane.
  // Model the returns at the springings rather than drawing a flat crossbar.
  function portal(x, crown, rise, width) {
    const point = t => [x, crown - rise * t * t, .328 * t];
    for (let i = -6; i < 6; i++) beam(point(i / 6), point((i + 1) / 6), width, steel);
    box(x, crown + .046, 0, width * 1.15, .050, .681, limestone);
    for (const s of sides) {
      box(x, crown - rise * .255, .229*s, width * .74, rise * .48, .022, web);
      box(x, crown - rise * .116, .154*s, width * .74, rise * .25, .017, web);
    }
  }

  for (const sign of sides) {
    const x = sign * tower;
    // Reveal the stone courses above a darker tidal stain.
    box(x, .035, 0, .410, .170, 1.038, granite);
    box(x, .132, 0, .374, .026, 1.006, concrete);
    box(x, .232, 0, .300, .176, .926, 0xafa597);
    box(x, .342, 0, .336, .043, .961, limestone);
    box(x, .427, 0, .231, .128, .863, concrete);
    box(x, .495, 0, .307, .031, .904, joint);
    for (const s of sides) {
      const z = s * .363;
      box(x, .440, z, .292, .144, .220, limestone);
      box(x, .523, z, .242, .026, .189, bronze);
      box(x, .652, z, .194, .233, .183, 0xbab2a4);
      box(x, .790, z, .220, .041, .201, limestone);
      box(x, .829, z, .160, .036, .163, bronze);
      // The steel legs lean inward slightly. Edge flanges and a warm reveal
      // preserve the tower silhouette against the dark water and sky.
      const leg = (y, offset = 0, side = 0) =>
        [x + offset, y, s * (.363 - .024 * ((y - .846) / 1.782) + side)];
      beam(leg(.842), leg(2.629), .118, steel);
      for (const a of sides) {
        beam(leg(.841, a * .056), leg(2.628, a * .056), .024, limestone);
        beam(leg(.847, a * .047, .060), leg(2.617, a * .047, .060), .015, edge);
      }
      beam(leg(.862, 0, .061), leg(2.583, 0, .061), .033, 0x7d776d);
      beam(leg(.896, 0, .080), leg(2.548, 0, .080), .007, 0xffb962, true);
      for (const y of [1.040, 1.518, 1.967, 2.39, 2.607]) {
        const center = leg(y);
        box(...center, .148, .025, .166, 0xbeb3a3);
        box(x, y - .019, center[2], .141, .010, .151, joint);
      }
      // Cable saddle, cast shoes and a recessed aviation lamp.
      const cap = .339*s;
      box(x, 2.647, cap, .191, .052, .188, limestone);
      box(x, 2.688, cap, .167, .034, .149, bronze);
      box(x, 2.722, cap, .139, .035, .126, brass);
      box(x, 2.756, cap, .111, .036, .108, steel);
      box(x, 2.786, cap, .093, .023, .092, bronze);
      box(x, 2.811, cap, .033, .028, .033, charcoal);
      box(x, 2.837, cap, .024, .022, .024, 0xff4635, true);
      for (const a of sides) {
        box(x + a*.072, 2.688, cap + s*.077, .026, .052, .022, 0x966539);
      }
      // Curved knee braces support the inspection walk beside each pier.
      for (const a of sides) {
        const point = t => [x + a * (.110 + .529*t), .342 + .164*(2*t-t*t), .273*s];
        for (let i = 0; i < 6; i++) beam(point(i/6), point((i+1)/6), .033, 0x858b8b);
      }
      box(x, .276, .476*s, .075, .052, .022, charcoal);
      box(x, .278, .490*s, .041, .024, .011, sign < 0 ? 0xff502a : 0x60e4bb, true);
    }
    portal(x, 1.48, .222, .058);
    portal(x, 2.532, .199, .068);
    for (const s of sides) {
      box(sign*anchorage, .62, s*.349, .305, .382, .239, concrete);
      box(sign*anchorage, .831, s*.349, .239, .043, .203, limestone);
      box(sign*anchorage, .862, s*.349, .181, .024, .143, bronze);
    }
  }

  // The center span hangs under a distributed deck load. Shorter backstays
  // terminate at the massive anchor shoes, with a shallower sag at the ends.
  function cable(side, sample, segments, hangers) {
    const offset = p => [p[0], p[1]+.010, p[2]+side*.010];
    let previous = sample(0);
    for (let i = 1; i <= segments; i++) {
      const next = sample(i / segments);
      beam(previous, next, .022, 0x747373);
      beam(offset(previous), offset(next), .008, 0xe1c49c);
      previous = next;
    }
    for (let i = 1; i < hangers; i++) {
      const [x,y,z] = sample(i / hangers);
      beam([x,.656,z],[x,y,z],.0085, 0xb9bcc0);
      box(x, .677, z, .030, .078, .031, joint);
      box(x, y - .009, z, .032, .042, .031, bronze);
      if (i % 2 === 0) {
        box(x, y + .013, z + .018*side, .020, .019, .015, pearl, true);
      }
    }
  }
  for (const s of sides) {
    cable(s, t => {
      const u = 2*t - 1;
      return [tower*u, 1.113 + (seat - 1.113)*u*u, .339*s];
    }, 56, 28);
    for (const a of sides) cable(s, t => [
      a*(tower + (anchorage-tower)*t),
      seat + (.866-seat)*t - .64*t*(1-t),
      s*(.339 + .010*t)
    ], 24, 12);
  }

  // Broken spacing and a few longer vehicles avoid repeating traffic patterns.
  const paint = [0x405262, 0xdecebc, 0x9b5749, 0xe0dfd2, 0x4b4d54, 0xabafb0, 0x556c72];
  for (const s of sides) for (let i = 0; i < 9; i++) {
    const x = -4.92 + 1.219*i + .211*Math.sin(i*7.91 + 2.3*s);
    const z = .111*s, van = (i + s*2) % 6 === 0;
    const w = van ? .187 : .147 + .013*Math.sin(4*i);
    const color = paint[(3*i + 3+s) % paint.length];
    box(x, .690, z, w * .85, .016, .069, charcoal);
    box(x, .706, z, w, .027, .072, color);
    box(x - s*.008, .730, z, w*(van ? .80 : .58), van ? .043 : .027, .063, 0x374554);
    box(x - s*.010, van ? .754 : .746, z, w*(van ? .78 : .49), .007, .064, color);
    for (const a of sides) {
      box(x + s*(w*.5+.002), .707, z + a*.024, .006, .011, .016, 0xffe3b1, true);
      box(x - s*(w*.5+.002), .708, z + a*.024, .006, .010, .016, 0xfc502a, true);
    }
  }
}
