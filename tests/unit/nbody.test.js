// N-body core: integrators, convention-C1 initial conditions, baked ephemeris tables.
// Tolerances are set from the expected size of each error (stated beside each), not tuned to the results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Vector3 } from '../../js/lib/three.module.min.js';
import { Orbit } from '../../js/core/orbit.js';
import { NBody, SCHEMES } from '../../js/core/nbody/integrator.js';
import { systemFromDefs, systemFromGame } from '../../js/core/nbody/initial.js';
import { bakeEphemeris, EphemerisTable } from '../../js/core/nbody/ephemeris.js';
import { SYSTEM } from '../../js/core/bodies.js';

const TAU = 2 * Math.PI;
const sub3 = (s, i, j) => [s[6 * i] - s[6 * j], s[6 * i + 1] - s[6 * j + 1], s[6 * i + 2] - s[6 * j + 2]];
const subV = (s, i, j) => [s[6 * i + 3] - s[6 * j + 3], s[6 * i + 4] - s[6 * j + 4], s[6 * i + 5] - s[6 * j + 5]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const arr = v => [v.x, v.y, v.z];
const norm = a => Math.hypot(a[0], a[1], a[2]);

/** Two bodies on a Kepler orbit (relative elements, mu = g1 + g2), barycentric. */
function twoBody(g1, g2, el) {
  const o = Orbit.fromElements(el, g1 + g2, 0);
  const { r, v } = o.stateAt(0);
  const f1 = g1 / (g1 + g2), f2 = g2 / (g1 + g2);
  const st = new Float64Array([
    -f2 * r.x, -f2 * r.y, -f2 * r.z, -f2 * v.x, -f2 * v.y, -f2 * v.z,
    f1 * r.x, f1 * r.y, f1 * r.z, f1 * v.x, f1 * v.y, f1 * v.z]);
  return { gms: new Float64Array([g1, g2]), state: st, orbit: o };
}

// a small hierarchical system used by several tests: star, two planets, a moon, a massless particle
const TREE = [
  { id: 'star', parent: null, gm: 1e20 },
  { id: 'inner', parent: 'star', gm: 4e14, orbit: [1e11, 0.05, 3, 20, 40, 1.0] },
  { id: 'moon', parent: 'inner', radius: 1e6, surfaceG: 5, orbit: [1e8, 0.02, 10, 30, 50, 2.0] },
  { id: 'outer', parent: 'star', gm: 2e16, orbit: [3e11, 0.1, 5, 100, 10, 4.0] },
];

// ------------------------------------------------------------------------------------------ two-body vs closed form
test('two-body circular orbit follows orbit.js closed form (yoshida6)', () => {
  const a = 2e7;
  const { gms, state, orbit } = twoBody(4e14, 1e14, { a, e: 0, i: 25, lan: 40, argp: 0, M0: 0.7 });
  const T = orbit.period;
  const nb = new NBody(gms, state, 0);
  nb.advance(10 * T, T / 1000, 'yoshida6');
  // order-6 error at omega*h = 2pi/1000 is ~(6e-3)^6 = 6e-14 per radian, x 63 rad: far below 1e-10 of a
  const err = dist(sub3(nb.state, 1, 0), arr(orbit.posAt(10 * T)));
  assert.ok(err < 1e-10 * a, `position error ${err} m`);
  const verr = dist(subV(nb.state, 1, 0), arr(orbit.velAt(10 * T)));
  assert.ok(verr < 1e-10 * TAU * a / T, `velocity error ${verr} m/s`);
});

test('two-body eccentric orbit (e = 0.6) follows orbit.js closed form (yoshida6, yoshida8)', () => {
  const a = 2e7;
  const { gms, state, orbit } = twoBody(4e14, 1e14, { a, e: 0.6, i: 70, lan: 200, argp: 120, M0: 2.5 });
  const T = orbit.period;
  for (const scheme of ['yoshida6', 'yoshida8']) {
    const nb = new NBody(gms, state, 0);
    nb.advance(10 * T, T / 4000, scheme);
    // at periapsis the step is 1/4000 of a period at 16x the mean angular rate: (16 * 2pi/4000)^6 ~ 1e-11
    const err = dist(sub3(nb.state, 1, 0), arr(orbit.posAt(10 * T)));
    assert.ok(err < 1e-9 * a, `${scheme}: position error ${err} m`);
  }
});

// ------------------------------------------------------------------------------------------ orders
test('each scheme converges at its nominal order (step halving)', () => {
  const a = 2e7;
  const { gms, state, orbit } = twoBody(4e14, 1e14, { a, e: 0.5, i: 20, lan: 30, argp: 40, M0: 0.3 });
  const T = orbit.period, R = arr(orbit.posAt(T));
  const err = (N, s) => {
    const nb = new NBody(gms, state, 0);
    for (let k = 0; k < N; k++) nb.step(T / N, s);
    return dist(sub3(nb.state, 1, 0), R) / a;
  };
  // step counts in the asymptotic range, with errors well above round-off (1e-5 .. 1e-11)
  const plan = { leapfrog: [800, 1600, 3200], yoshida4: [200, 400, 800], yoshida6: [100, 200, 400], yoshida8: [100, 200, 400] };
  for (const [s, Ns] of Object.entries(plan)) {
    const p = SCHEMES[s].order;
    const e = Ns.map(N => err(N, s));
    for (let k = 1; k < e.length; k++) {
      const measured = Math.log2(e[k - 1] / e[k]);
      assert.ok(Math.abs(measured - p) < 0.3, `${s}: measured order ${measured.toFixed(3)} (errors ${e.map(x => x.toExponential(2))})`);
    }
  }
});

test('composition weights are symmetric and sum to one; stage counts 1, 3, 7, 15', () => {
  const stages = { leapfrog: 1, yoshida4: 3, yoshida6: 7, yoshida8: 15 };
  for (const [s, sc] of Object.entries(SCHEMES)) {
    assert.equal(sc.weights.length, stages[s]);
    const w = sc.weights;
    let sum = 0;
    for (let k = 0; k < w.length; k++) { sum += w[k]; assert.equal(w[k], w[w.length - 1 - k]); }
    assert.ok(Math.abs(sum - 1) < 1e-15, `${s}: sum ${sum}`);
  }
});

// ------------------------------------------------------------------------------------------ conservation
test('energy has no secular drift over 2000 orbits; angular momentum conserved to round-off', () => {
  const { gms, state, orbit } = twoBody(4e14, 1e14, { a: 2e7, e: 0.5, i: 20, lan: 30, argp: 40, M0: 0.3 });
  const T = orbit.period;
  for (const [scheme, N] of [['leapfrog', 400], ['yoshida6', 100]]) {
    const nb = new NBody(gms, state, 0);
    const E0 = nb.energy(), L0 = nb.angularMomentum();
    const maxIn = [0, 0];   // max |dE/E| over the first and the last 200 orbits
    let maxL = 0;
    for (let orbitNo = 0; orbitNo < 2000; orbitNo++) {
      for (let k = 0; k < N; k++) {
        nb.step(T / N, scheme);
        if (k % 10 === 0) {
          const dE = Math.abs((nb.energy() - E0) / E0);
          if (orbitNo < 200) maxIn[0] = Math.max(maxIn[0], dE);
          if (orbitNo >= 1800) maxIn[1] = Math.max(maxIn[1], dE);
        }
      }
      const L = nb.angularMomentum();
      maxL = Math.max(maxL, dist(L, L0) / norm(L0));
    }
    // bounded oscillation: the last 200 orbits are no worse than the first 200 (a secular drift would grow 10x)
    assert.ok(maxIn[1] < 1.5 * maxIn[0] + 1e-14, `${scheme}: |dE/E| first ${maxIn[0]}, last ${maxIn[1]}`);
    // central pair forces: every kick and drift conserves L exactly; only round-off remains (2e5..8e5 steps)
    assert.ok(maxL < 1e-12, `${scheme}: |dL|/|L| ${maxL}`);
  }
});

test('linear momentum conserved and barycentre moves uniformly', () => {
  const sys = systemFromDefs(TREE, 0);
  const st = Float64Array.from(sys.state);
  const drift = [3.5, -1.25, 0.75];   // give the whole system a uniform velocity (m/s)
  for (let i = 0; i < sys.gms.length; i++) for (let k = 0; k < 3; k++) st[6 * i + 3 + k] += drift[k];
  const nb = new NBody(sys.gms, st, 0);
  const P0 = nb.linearMomentum(), B0 = nb.barycentre();
  const T = 3e6;
  nb.advance(T, 600, 'yoshida6');
  const P1 = nb.linearMomentum(), B1 = nb.barycentre();
  const Mtot = sys.gms.reduce((a, b) => a + b, 0);
  // pairwise antisymmetric forces: P changes only by round-off of the velocity sums (~1e-15 of gm*v)
  assert.ok(dist(P1, P0) < 1e-13 * Mtot * 3e4, `|dP| = ${dist(P1, P0)}`);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(B1.v[k] - drift[k]) < 1e-12, `barycentre velocity ${B1.v}`);
    // position: ~1e-16 of the planet distances per step, compensated: 1 mm is generous
    assert.ok(Math.abs(B1.r[k] - (B0.r[k] + drift[k] * T)) < 1e-3, `barycentre ${B1.r[k]} vs ${B0.r[k] + drift[k] * T}`);
  }
});

// ------------------------------------------------------------------------------------------ reversibility, stepping
const ulp = x => (x === 0 ? Number.MIN_VALUE : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52));

test('time reversal: +h then -h returns to the start (every scheme)', () => {
  const sys = systemFromDefs(TREE, 0);
  for (const scheme of Object.keys(SCHEMES)) {
    // (a) 200 steps each way: every component back to within a few units in the last place of its vector
    // (position or velocity of that body: a small component carries the rounding of the large ones)
    let nb = new NBody(sys.gms, sys.state, 0);
    for (let k = 0; k < 200; k++) nb.step(500, scheme);
    for (let k = 0; k < 200; k++) nb.step(-500, scheme);
    for (let k = 0; k < nb.state.length; k++) {
      const v0 = k - (k % 3), mag = Math.max(Math.abs(sys.state[v0]), Math.abs(sys.state[v0 + 1]), Math.abs(sys.state[v0 + 2]));
      const u = Math.abs(nb.state[k] - sys.state[k]) / ulp(mag);
      assert.ok(u <= 8, `${scheme} component ${k}: back to within ${u} ulp`);
    }
    // (b) 2000 steps (3 moon orbits): ulp-level differences between the outward and the return path are then
    // amplified by the orbital shear, ~ (1 + omega_moon T) = 21 for the moon. Bound: 10 ulp of the largest
    // coordinate (3e11 m: 6e-5 m) times that, and omega_moon times it for velocities.
    nb = new NBody(sys.gms, sys.state, 0);
    for (let k = 0; k < 2000; k++) nb.step(500, scheme);
    let moved = 0;
    for (let i = 0; i < nb.n; i++) moved = Math.max(moved, dist(sub3(nb.state, i, 0), sub3(sys.state, i, 0)));
    assert.ok(moved > 1e6, 'the test should actually move things');
    for (let k = 0; k < 2000; k++) nb.step(-500, scheme);
    const wMoon = TAU / sys.periods.find(p => p.id === 'moon').c1Period;
    const tolP = 10 * ulp(3e11) * (1 + wMoon * 1e6), tolV = wMoon * tolP + 10 * ulp(3e4);
    for (let i = 0; i < nb.n; i++) {
      const dp = Math.hypot(nb.state[6 * i] - sys.state[6 * i], nb.state[6 * i + 1] - sys.state[6 * i + 1], nb.state[6 * i + 2] - sys.state[6 * i + 2]);
      const dv = Math.hypot(nb.state[6 * i + 3] - sys.state[6 * i + 3], nb.state[6 * i + 4] - sys.state[6 * i + 4], nb.state[6 * i + 5] - sys.state[6 * i + 5]);
      assert.ok(dp < tolP, `${scheme} body ${i}: position back to ${dp} m (bound ${tolP})`);
      assert.ok(dv < tolV, `${scheme} body ${i}: velocity back to ${dv} m/s (bound ${tolV})`);
    }
    assert.ok(Math.abs(nb.t) < 1e-9, `${scheme}: t back to ${nb.t}`);
  }
});

test('advance() lands exactly on t1 with equal steps <= hMax, forwards and backwards', () => {
  const sys = systemFromDefs(TREE, 0);
  const nb = new NBody(sys.gms, sys.state, 100);
  assert.equal(nb.advance(100 + 1000.5, 100, 'leapfrog'), 11);
  assert.equal(nb.t, 1100.5);
  assert.equal(nb.advance(-50, 100, 'leapfrog'), 12);
  assert.equal(nb.t, -50);
  assert.equal(nb.advance(-50, 100), 0);
  // advance(t) equals the same number of explicit equal steps
  const a = new NBody(sys.gms, sys.state, 0), b = new NBody(sys.gms, sys.state, 0);
  a.advance(7000, 1000);
  for (let k = 0; k < 7; k++) b.step(1000);
  assert.deepEqual(Array.from(a.state), Array.from(b.state));
});

test('massless particle feels the bodies and leaves them untouched; outside state edits are honoured', () => {
  const sys = systemFromDefs(TREE, 0);
  const plain = new NBody(sys.gms, sys.state, 0);
  const withShip = new NBody(sys.gms, sys.state, 0);
  // a ship in a circular orbit 2e7 m from 'inner' (index 1)
  const gm = sys.gms[1], r = 2e7, vc = Math.sqrt(gm / r);
  const s = sys.state;
  const ship = withShip.addParticle([s[6] + r, s[7], s[8], s[9], s[10], s[11] + vc]);
  assert.equal(ship, 4);
  assert.equal(withShip.n, 5);
  assert.equal(withShip.gms[ship], 0);
  const T = TAU * Math.sqrt(r ** 3 / gm);
  plain.advance(T, T / 400);
  withShip.advance(T, T / 400);
  for (let k = 0; k < 6 * 4; k++) assert.equal(withShip.state[k], plain.state[k]);
  // after one period the ship is back near its start relative to 'inner' (perturbed by the moon and the star)
  const rel = sub3(withShip.state, ship, 1);
  assert.ok(dist(rel, [r, 0, 0]) < 1e-2 * r, `ship relative position ${rel}`);
  // energy of a massless particle is not counted
  assert.equal(withShip.energy(), plain.energy());
  // an outside edit (moving the ship) takes effect on the next step
  const before = withShip.state[6 * ship], vx = withShip.state[6 * ship + 3];
  withShip.state[6 * ship] += 1e6;
  withShip.step(1, 'leapfrog');
  // one second of flight at ~3e4 m/s from the edited position (gravity changes it by well under a metre)
  assert.ok(Math.abs(withShip.state[6 * ship] - (before + 1e6 + vx)) < 1);
});

test('toBarycentric puts the barycentre at rest at the origin', () => {
  const gms = new Float64Array([5, 1, 0]);
  const st = new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 1, 1, 100, 100, 100, 0, 0, 0]);
  const b = NBody.toBarycentric(gms, st);
  const nb = new NBody(gms, b, 0);
  const { r, v } = nb.barycentre();
  for (let k = 0; k < 3; k++) { assert.ok(Math.abs(r[k]) < 1e-14); assert.ok(Math.abs(v[k]) < 1e-14); }
  assert.ok(Math.abs(b[12] - (100 - (5 * 1 + 7) / 6)) < 1e-13, 'massless particle shifted with the frame');
});

// ------------------------------------------------------------------------------------------ convention C1
test('C1: tree set-up gives barycentre at rest and the expected relative orbits', () => {
  for (const t of [0, 1.234e6]) {
    const sys = systemFromDefs(TREE, t);
    assert.deepEqual(sys.ids, ['star', 'inner', 'moon', 'outer']);
    assert.deepEqual(Array.from(sys.parents), [-1, 0, 1, 0]);
    const g = sys.gms;
    assert.equal(g[2], 5 * 1e6 * 1e6);
    const nb = new NBody(g, sys.state, t);
    const { r, v } = nb.barycentre();
    assert.ok(norm(r) < 1e-3, `barycentre at ${r}`);        // 1e-16 of 3e11 m, summed
    assert.ok(norm(v) < 1e-12, `barycentre moves at ${v}`);
    const el = d => { const [a, e, i, lan, argp, M0] = d.orbit; return { a, e, i, lan, argp, M0 }; };
    // the moon relative to its planet's centre: elements with mu = GM(inner) + GM(moon)
    const om = Orbit.fromElements(el(TREE[2]), g[1] + g[2], 0).stateAt(t);
    // exact up to the rounding of the barycentric coordinates: ulp(1e11 m) = 1.5e-5 m, ulp(3e4 m/s) = 3.6e-12 m/s
    assert.ok(dist(sub3(sys.state, 2, 1), arr(om.r)) < 1e-4, 'moon position relative to inner');
    assert.ok(dist(subV(sys.state, 2, 1), arr(om.v)) < 1e-11, 'moon velocity relative to inner');
    // the inner planet's subtree barycentre relative to the star's centre: mu = GM(star) + GM(inner) + GM(moon)
    const bary = q => (g[1] * sys.state[6 + q] + g[2] * sys.state[12 + q]) / (g[1] + g[2]);
    const op = Orbit.fromElements(el(TREE[1]), g[0] + g[1] + g[2], 0).stateAt(t);
    const bp = [0, 1, 2].map(q => bary(q) - sys.state[q]);
    const bv = [3, 4, 5].map(q => bary(q) - sys.state[q]);
    assert.ok(dist(bp, arr(op.r)) < 1e-4, `inner barycentre off by ${dist(bp, arr(op.r))} m`);
    assert.ok(dist(bv, arr(op.v)) < 1e-10, 'inner barycentre velocity');
    // the outer planet sees only the star's centre
    const oo = Orbit.fromElements(el(TREE[3]), g[0] + g[3], 0).stateAt(t);
    assert.ok(dist(sub3(sys.state, 3, 0), arr(oo.r)) < 1e-4);
    // period table
    const pm = sys.periods.find(p => p.id === 'moon');
    assert.ok(Math.abs(pm.railsPeriod - TAU * Math.sqrt(1e24 / g[1])) < 1e-6);
    assert.ok(Math.abs(pm.c1Period - TAU * Math.sqrt(1e24 / (g[1] + g[2]))) < 1e-6);
    assert.ok(Math.abs(pm.relDiff - (Math.sqrt(g[1] / (g[1] + g[2])) - 1)) < 1e-14);
  }
});

test('C1: a star-planet pair integrates exactly onto its C1 Kepler orbit, not the rails one', () => {
  const defs = [{ id: 's', parent: null, gm: 1e20 }, { id: 'p', parent: 's', gm: 1e17, orbit: [1e11, 0.2, 7, 50, 60, 0.5] }];
  const sys = systemFromDefs(defs, 0);
  const { railsPeriod, c1Period } = sys.periods[0];
  const nb = new NBody(sys.gms, sys.state, 0);
  const t = 20 * c1Period;
  nb.advance(t, c1Period / 2000, 'yoshida6');
  const el = { a: 1e11, e: 0.2, i: 7, lan: 50, argp: 60, M0: 0.5 };
  const c1 = arr(Orbit.fromElements(el, 1e20 + 1e17, 0).posAt(t));
  const rails = arr(Orbit.fromElements(el, 1e20, 0).posAt(t));
  const rel = sub3(nb.state, 1, 0);
  assert.ok(dist(rel, c1) < 1e-9 * 1e11, `C1 error ${dist(rel, c1)} m`);
  assert.ok(dist(rel, rails) > 1e-3 * 1e11, 'rails orbit should be visibly different (0.05 % period)');
  assert.ok(c1Period < railsPeriod);
});

test('C1: moon around a planet returns after its C1 period, not its rails period', () => {
  const defs = [
    { id: 's', parent: null, gm: 1e20 },
    { id: 'p', parent: 's', gm: 4e14, orbit: [1e11, 0, 0, 0, 0, 0] },
    { id: 'm', parent: 'p', gm: 5e12, orbit: [1e8, 0, 0, 0, 0, 1.0] },
  ];
  const sys = systemFromDefs(defs, 0);
  const pm = sys.periods.find(p => p.id === 'm');
  const r0 = sub3(sys.state, 2, 1);
  const after = T => { const nb = new NBody(sys.gms, sys.state, 0); nb.advance(T, T / 1000); return dist(sub3(nb.state, 2, 1), r0); };
  const eC1 = after(pm.c1Period), eRails = after(pm.railsPeriod);
  // the star's tide (~2.5e-4 of the planet's pull) perturbs the closure; the mass term is 0.6 % of the period
  assert.ok(eC1 < 0.2 * eRails, `closure after C1 period ${eC1} m, after rails period ${eRails} m`);
});

test('C1: systemFromGame matches systemFromDefs on the DEFS table of bodies.js', () => {
  // parse DEFS as data (it is not exported); VERDA_SEA is the only identifier it uses
  const src = readFileSync(new URL('../../js/core/bodies.js', import.meta.url), 'utf8');
  const i0 = src.indexOf('const DEFS = ['), i1 = src.indexOf('\n];', i0);
  const sea = /const VERDA_SEA = (-?[\d.]+)/.exec(src);
  const defs = new Function('VERDA_SEA', 'return ' + src.slice(i0 + 'const DEFS = '.length, i1 + 2))(sea ? +sea[1] : 0);
  for (const t of [0, 5e7]) {
    const a = systemFromDefs(defs, t), b = systemFromGame(SYSTEM, t);
    assert.deepEqual(a.ids, b.ids);
    assert.deepEqual(Array.from(a.gms), Array.from(b.gms));
    for (let k = 0; k < a.state.length; k++) {
      const scale = k % 6 < 3 ? 1e-12 * 3e11 : 1e-12 * 1e5;
      assert.ok(Math.abs(a.state[k] - b.state[k]) < scale, `component ${k}: ${a.state[k]} vs ${b.state[k]}`);
    }
  }
  // the moons' periods move by their own mass (docs/PHYSICS_VERIFICATION.md: Pell 0.89 %, Nym 2.0 %)
  const per = Object.fromEntries(systemFromGame(SYSTEM, 0).periods.map(p => [p.id, p.relDiff]));
  assert.ok(Math.abs(per.pell + 0.0089) < 0.0005 && Math.abs(per.nym + 0.020) < 0.001, JSON.stringify(per));
});

// ------------------------------------------------------------------------------------------ ephemeris table
test('ephemeris: quintic Hermite read-back matches direct integration at off-sample times', () => {
  const sys = systemFromDefs(TREE, 0);
  const g = sys.gms, pm = sys.periods.find(p => p.id === 'moon').c1Period;
  const h = pm / 1000;
  const read = (sampleDt, method) => {
    const tab = bakeEphemeris(sys, { t0: 0, t1: 3 * pm, h, sampleDt });
    tab.method = method;
    let worst = 0, worstV = 0;
    for (let k = 0; k < 12; k++) {
      const t = (k + 0.37) * 3 * pm / 12.3;
      const nb = new NBody(g, sys.state, 0);
      nb.advance(t, h);
      worst = Math.max(worst, dist(tab.posAt('moon', t), sub3(nb.state, 2, 1)));
      worst = Math.max(worst, dist(tab.globalPosAt('inner', t), [nb.state[6], nb.state[7], nb.state[8]]));
      worstV = Math.max(worstV, dist(tab.velAt('moon', t), subV(nb.state, 2, 1)));
    }
    return { worst, worstV, tab };
  };
  // quintic Hermite bound: |f^(6)| dt^6 / 46080 with |f^(6)| ~ a w^6 (1 + O(e)) for the moon about its planet
  const a = 1e8;
  for (const div of [20, 40]) {
    const dt = pm / div, w = TAU / pm;
    const bound = a * Math.pow(w * dt, 6) / 46080;
    const { worst } = read(dt, 'quintic');
    assert.ok(worst < 2 * bound, `quintic, dt = P/${div}: ${worst} m vs bound ${bound} m`);
  }
  const q20 = read(pm / 20, 'quintic'), q40 = read(pm / 40, 'quintic'), c20 = read(pm / 20, 'cubic');
  assert.ok(q20.worst / q40.worst > 30, `quintic should fall ~64x per halving: ${q20.worst} -> ${q40.worst}`);
  assert.ok(c20.worst > 10 * q20.worst, `cubic ${c20.worst} vs quintic ${q20.worst}`);
  // velocity read-back: one order of dt less than position, relative to the orbital speed
  assert.ok(q40.worstV < 1e-5 * TAU * a / pm, `velocity error ${q40.worstV}`);
});

test('ephemeris: samples are reproduced exactly; out-of-range reads throw or clamp; output kinds', () => {
  const sys = systemFromDefs(TREE, 0);
  const tab = bakeEphemeris(sys, { t0: 0, t1: 1e6, h: 500, sampleDt: 1e4 });
  assert.equal(tab.count, 101);
  assert.equal(tab.t1, 1e6);
  assert.equal(tab.byteSize, 101 * 4 * 6 * 8);
  // at t = 0 the table returns the initial state exactly
  assert.deepEqual(tab.globalPosAt('moon', 0), [sys.state[12], sys.state[13], sys.state[14]]);
  assert.deepEqual(tab.globalVelAt(2, 0), [sys.state[15], sys.state[16], sys.state[17]]);
  assert.deepEqual(tab.posAt('star', 5e5), [0, 0, 0]);
  // sample k equals direct integration of k*1e4 s with the same steps
  const nb = new NBody(sys.gms, sys.state, 0);
  nb.advance(3e5, 500);
  const p = tab.globalPosAt('outer', 3e5);
  for (let q = 0; q < 3; q++) assert.ok(Math.abs(p[q] - nb.state[18 + q]) < 1e-4, `${p[q]} vs ${nb.state[18 + q]}`);
  // output kinds
  const v3 = new Vector3();
  assert.equal(tab.posAt('moon', 12345, v3), v3);
  const a3 = [0, 0, 0];
  assert.equal(tab.posAt('moon', 12345, a3), a3);
  assert.deepEqual(arr(v3), a3);
  const f3 = new Float64Array(3);
  tab.posAt('moon', 12345, f3);
  assert.deepEqual(Array.from(f3), a3);
  // range
  assert.throws(() => tab.posAt('moon', -1), RangeError);
  assert.throws(() => tab.posAt('moon', 1e6 + 1), RangeError);
  assert.throws(() => tab.posAt('nobody', 1), /unknown body/);
  tab.clamp = true;
  assert.deepEqual(tab.posAt('moon', 2e6), tab.posAt('moon', 1e6));
  // the stats
  assert.ok(tab.stats.energyDriftMax < 1e-12 && tab.stats.angMomDriftMax < 1e-12, JSON.stringify(tab.stats));
});

test('ephemeris: JSON round trip is exact', () => {
  const sys = systemFromDefs(TREE, 2e5);
  const tab = bakeEphemeris(sys, { t0: 0, t1: 5e5, h: 700, sampleDt: 9e3 });
  const text = JSON.stringify(tab);
  const back = EphemerisTable.fromJSON(text);
  assert.deepEqual(back.ids, tab.ids);
  assert.equal(back.t0, 0);
  assert.equal(back.dt, tab.dt);
  assert.deepEqual(Array.from(back.pos), Array.from(tab.pos));
  assert.deepEqual(Array.from(back.vel), Array.from(tab.vel));
  assert.deepEqual(Array.from(back.acc), Array.from(tab.acc));
  for (const t of [0, 1234.5, 3.3e5, 5e5]) {
    for (const id of tab.ids) {
      assert.deepEqual(back.posAt(id, t), tab.posAt(id, t));
      assert.deepEqual(back.globalVelAt(id, t), tab.globalVelAt(id, t));
    }
  }
  // base64 float64: 4/3 bytes per byte plus a small header
  assert.ok(text.length < 1.4 * tab.byteSize + 2000, `${text.length} chars for ${tab.byteSize} bytes`);
});

test('EphemerisTable accepts a Body-like object, as the engine-seams ephemeris provider passes', async () => {
  const { systemFromDefs } = await import('../../js/core/nbody/initial.js');
  const { bakeEphemeris } = await import('../../js/core/nbody/ephemeris.js');
  const s = systemFromDefs([
    { id: 'star', parent: null, gm: 1e18 },
    { id: 'pl', parent: 'star', gm: 4e12, orbit: { a: 1e10, e: 0.1, i: 0, lan: 0, argp: 0, M0: 0 } },
  ], 0);
  const tab = bakeEphemeris(s, { t0: 0, t1: 86400, h: 600, sampleDt: 3600 });
  const byId = tab.posAt('pl', 5000), byBody = tab.posAt({ id: 'pl' }, 5000);
  assert.deepEqual(Array.from(byBody), Array.from(byId));
  const out = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } };
  assert.equal(tab.globalPosAt({ id: 'pl' }, 5000, out), out, 'returns the out vector it was given');
});
