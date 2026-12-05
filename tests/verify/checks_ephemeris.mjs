// Group 6: the n-body core (js/core/nbody/) against its independent reference (tests/verify/ref_nbody.mjs) and
// against the real Solar System from JPL Horizons.
//
// The game side and the reference were written by different agents, neither reading the other's code, from one shared
// spec (docs/NBODY.md). The game integrates with fixed-step Yoshida compositions; the reference with an adaptive
// 15th-order Gauss-Radau integrator (IAS15 form). Every tolerance below was set before the check was first run, from
// the physics or from the game side's own error estimate, and is stated in docs/PHYSICS_VERIFICATION.md section 6.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM, simpleShip, spawn, World } from './harness.mjs';
import * as AP from '../../js/core/autopilot.js';
import { NBody } from '../../js/core/nbody/integrator.js';
import { systemFromGame, systemFromDefs } from '../../js/core/nbody/initial.js';
import { bakeEphemeris } from '../../js/core/nbody/ephemeris.js';
import * as R from './ref.mjs';
import * as N from './ref_nbody.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 86400, YEAR = 365.25 * DAY, km = 1000;
const sys = R.readSystem();

// ------------------------------------------------------------------------------------------ helpers
const pos = (s, i) => [s[6 * i], s[6 * i + 1], s[6 * i + 2]];
const vel = (s, i) => [s[6 * i + 3], s[6 * i + 4], s[6 * i + 5]];
const relPos = (s, i, p) => p < 0 ? pos(s, i) : R.sub(pos(s, i), pos(s, p));
const relVel = (s, i, p) => p < 0 ? vel(s, i) : R.sub(vel(s, i), vel(s, p));

/** Game C1 set-up, plus the reference's state re-ordered into the game's body order. */
function setups(t = 0) {
  const g = systemFromGame(SYSTEM, t);
  const r = N.refInitialFromSystem(sys, t);
  const order = g.ids.map(id => r.ids.indexOf(id));
  const rs = new Float64Array(g.state.length);
  order.forEach((j, i) => { for (let c = 0; c < 6; c++) rs[6 * i + c] = r.state[6 * j + c]; });
  return { g, r, rs, rPeriods: order.map(j => r.periods[j]) };
}
const kind = (g, i) => g.parents[i] < 0 ? 'star' : (g.parents[g.parents[i]] < 0 ? 'planet' : 'moon');

/** Worst position / velocity difference, relative to the parent, per kind of body. */
function worstByKind(g, a, b) {
  const w = {};
  for (let i = 0; i < g.ids.length; i++) {
    const k = kind(g, i), p = g.parents[i];
    if (k === 'star') continue;
    const dp = R.norm(R.sub(relPos(a, i, p), relPos(b, i, p))), dv = R.norm(R.sub(relVel(a, i, p), relVel(b, i, p)));
    if (!w[k] || dp > w[k].dp) w[k] = { dp, dv: Math.max(dv, w[k] ? w[k].dv : 0), id: g.ids[i] };
    else w[k].dv = Math.max(w[k].dv, dv);
  }
  return w;
}

// ------------------------------------------------------------------------------------------ 6a set-up
function setup(S) {
  const { g, rs, rPeriods } = setups(0);
  S.ok('both sides build the same bodies', g.ids.length === sys.bodies.length && g.ids.every(id => sys.byId[id]), `${g.ids.length} bodies`);
  const w = worstByKind(g, g.state, rs);
  for (const k of ['planet', 'moon']) {
    S.check(`C1 initial state, game vs reference: worst ${k} position relative to parent (${w[k].id})`, 0, w[k].dp, 0.01, { unit: 'm' });
    S.check(`C1 initial state, game vs reference: worst ${k} velocity relative to parent`, 0, w[k].dv, 1e-8, { unit: 'm/s' });
  }
  const gc = new NBody(g.gms, g.state).barycentre();
  S.check('C1 barycentre at the origin', 0, R.norm(gc.r), 1e-3, { unit: 'm' });
  S.check('C1 barycentre at rest', 0, R.norm(gc.v), 1e-12, { unit: 'm/s' });
  let worst = 0, worstId = '';
  g.periods.forEach(p => {
    const rp = rPeriods[g.ids.indexOf(p.id)]; if (!rp) return;
    const d = Math.abs(p.relDiff - rp.rel); if (d > worst) { worst = d; worstId = p.id; }
  });
  S.check(`C1 vs rails period difference, game vs reference (worst ${worstId})`, 0, worst, 1e-12);
  for (const id of ['pell', 'nym']) {
    const p = g.periods.find(q => q.id === id);
    if (p) S.info(`${id}: C1 period vs the game's rails period (moon mass now counted)`, p.relDiff * 100, '%');
  }
}

// ------------------------------------------------------------------------------------------ 6b propagation
function propagation(S, long) {
  const { g, rs } = setups(0);
  const span = long ? YEAR : 30 * DAY, h = 360;
  const tol = long ? { moon: 20, planet: 0.1 } : { moon: 2, planet: 0.01 };
  const nb = new NBody(g.gms, g.state);
  const t0w = Date.now();
  nb.advance(span, h, 'yoshida6');
  const gameMs = Date.now() - t0w;
  const t1w = Date.now();
  const ref = N.refPropagate(g.gms, rs, 0, span, { rtol: 1e-12 });
  const refMs = Date.now() - t1w;
  const label = long ? '1 year' : '30 days';
  const w = worstByKind(g, nb.state, ref.state);
  for (const k of ['planet', 'moon']) {
    S.check(`whole system ${label}, yoshida6 h=${h} s vs reference: worst ${k} position rel. parent (${w[k].id})`, 0, w[k].dp, tol[k], { unit: 'm' });
  }
  S.info(`wall time for ${label}: game / reference`, `${(gameMs / 1000).toFixed(1)} / ${(refMs / 1000).toFixed(1)}`, 's');
  const e0 = N.refConserved(g.gms, rs), e1 = N.refConserved(g.gms, ref.state);
  S.check(`reference's own energy error over ${label} (soundness of the reference)`, 0, Math.abs((e1.E - e0.E) / e0.E), 1e-13);
}

// ------------------------------------------------------------------------------------------ 6c conserved quantities
function conservation(S, long) {
  const { g } = setups(0);
  const years = long ? 100 : 10, h = 720;
  const nb = new NBody(g.gms, g.state);
  const E0 = nb.energy(), L0 = nb.angularMomentum(), B0 = nb.barycentre();
  const ref0 = N.refConserved(g.gms, g.state);
  S.check('game energy() vs reference refConserved().E, same state', 0, Math.abs((E0 - ref0.E) / ref0.E), 1e-14);
  S.check('game angularMomentum() vs reference, same state', 0, R.norm(R.sub(L0, ref0.L)) / R.norm(ref0.L), 1e-14);
  let dE = 0, dL = 0;
  for (let y = 1; y <= years; y++) {
    nb.advance(y * YEAR, h, 'yoshida6');
    const c = N.refConserved(nb.gms, nb.state);        // measured by the reference's own formula
    dE = Math.max(dE, Math.abs((c.E - ref0.E) / ref0.E));
    dL = Math.max(dL, R.norm(R.sub(c.L, ref0.L)) / R.norm(ref0.L));
  }
  const B1 = nb.barycentre();
  S.check(`${years} years, h=${h} s: worst relative energy error (sampled yearly)`, 0, dE, 1e-12);
  S.check(`${years} years: worst relative angular-momentum error`, 0, dL, 1e-13);
  S.check(`${years} years: barycentre drift`, 0, R.norm(R.sub(B1.r, B0.r)), 1, { unit: 'm' });
}

// ------------------------------------------------------------------------------------------ 6d order and reversal
function orderAndReversal(S, long) {
  // star + planet + moon on eccentric orbits; the reference at tight tolerance is the truth
  const defs = [
    { id: 's', parent: null, gm: 1e18 },
    { id: 'p', parent: 's', gm: 4e12, orbit: { a: 1e10, e: 0.3, i: 5, lan: 20, argp: 40, M0: 0.3 } },
    { id: 'm', parent: 'p', gm: 5e10, orbit: { a: 2e7, e: 0.2, i: 10, lan: 60, argp: 10, M0: 1.0 } },
  ];
  const s = systemFromDefs(defs, 0);
  const T = R.TAU * Math.sqrt(2e7 ** 3 / 4.05e12), span = 3 * T;
  const truth = N.refPropagate(s.gms, s.state, 0, span, { rtol: 1e-14 }).state;
  const err = (scheme, h) => { const nb = new NBody(s.gms, s.state); nb.advance(span, h, scheme); return R.norm(R.sub(relPos(nb.state, 2, 1), relPos(truth, 2, 1))); };
  const H = { leapfrog: T / 400, yoshida4: T / 100, yoshida6: T / 40, yoshida8: T / 20 };
  const nominal = { leapfrog: 2, yoshida4: 4, yoshida6: 6, yoshida8: 8 };
  for (const sc of Object.keys(H)) {
    const e1 = err(sc, H[sc]), e2 = err(sc, H[sc] / 2);
    S.check(`${sc}: measured order by step halving against the reference`, nominal[sc], Math.log2(e1 / e2), 0.3, { note: `errors ${e1.toExponential(2)} / ${e2.toExponential(2)} m` });
  }
  // time reversal on the whole Starwright system. In exact arithmetic a symmetric composition returns exactly; in
  // float64 every step rounds, and a fast moon's orbit shears that noise along track. The bound is therefore taken from
  // the system's own sensitivity to rounding, measured here: D1 = how far the worst body ends up after the span when
  // every starting coordinate is moved by one unit in the last place (3 seeded trials, largest kept). The forward and
  // back legs make 2N steps; if each step adds rounding no larger than one ulp of every coordinate, independent from
  // step to step and amplified no more than a start-of-run error, the return error is at most D1 * sqrt(2N) (RMS).
  // This bound is loose; what catches a real asymmetry in the step is the step-size check below (and the 200-step
  // last-bit test in tests/unit/nbody.test.js): truncation error would shrink as h^p when the step is halved, rounding
  // does not.
  const { g } = setups(0);
  const span2 = long ? YEAR : 30 * DAY, H1 = 360;
  const nSteps = Math.ceil(span2 / H1);
  const back = h => {
    const nb = new NBody(g.gms, g.state);
    nb.advance(span2, h, 'yoshida6'); nb.advance(0, h, 'yoshida6');
    let w = 0, id = '';
    for (let i = 0; i < g.ids.length; i++) { const d = R.norm(R.sub(pos(nb.state, i), pos(g.state, i))); if (d > w) { w = d; id = g.ids[i]; } }
    return { w, id };
  };
  const ulp = x => x === 0 ? 0 : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52);
  const ahead = new NBody(g.gms, g.state); ahead.advance(span2, H1, 'yoshida6');
  let seed = 12345, D1 = 0;
  const sign = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 < 0.5 ? -1 : 1);
  for (let trial = 0; trial < 3; trial++) {
    const s0 = Float64Array.from(g.state); for (let k = 0; k < s0.length; k++) s0[k] += sign() * ulp(s0[k]);
    const b = new NBody(g.gms, s0); b.advance(span2, H1, 'yoshida6');
    for (let i = 0; i < g.ids.length; i++) D1 = Math.max(D1, R.norm(R.sub(pos(ahead.state, i), pos(b.state, i))));
  }
  const r1 = back(H1);
  const label = long ? '1 year' : '30 days';
  S.info(`whole system ${label}: divergence from a one-ulp change of every starting coordinate (D1)`, D1, 'm');
  S.check(`whole system ${label} forward then back, h=${H1} s: worst return error (${r1.id}), bound D1*sqrt(2N), N=${nSteps}`, 0, r1.w, D1 * Math.sqrt(2 * nSteps), { unit: 'm' });
  // Rounding noise scatters by a factor of a few from one step size to the next (log scatter about 0.45), so two step
  // sizes cannot tell it from truncation. Fit the slope of log(return error) against log(h) over eight step sizes
  // spanning 7.5x (standard error of the slope about 0.3 for that scatter). Any truncation part of a yoshida6
  // reversal error scales as h^6 or faster (slope >= 6); rounding gives a slope near 0. Bound: 2. (A first design
  // with five steps over 3.3x and a bound of 0.5 sat at one standard error and failed on noise: 0.58.)
  const hs = [120, 180, 240, 300, 360, 450, 600, 900], ys = hs.map(h => Math.log(h === H1 ? r1.w : back(h).w)), xs = hs.map(Math.log);
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  S.check(`forward then back: slope of log(return error) vs log(step), h = ${hs.join(', ')} s (truncation would give >= 6)`, 0, slope, 2, { note: ys.map(y => Math.exp(y).toExponential(2)).join(' / ') + ' m' });
}

// ------------------------------------------------------------------------------------------ 6e Lagrange points
function lagrange(S, long) {
  // Verda and Pell as a circular binary (true masses), test particles at L4, L5 and near L1
  const gm1 = sys.byId.verda.gm, gm2 = sys.byId.pell.gm, a = sys.byId.pell.elements.a;
  const mu = N.cr3bpMu(gm1, gm2), n = N.cr3bpMeanMotion(gm1, gm2, a), T = R.TAU / n;
  const L = N.cr3bpLagrange(mu);
  const rot = [[...L.L4, 0, 0, 0], [...L.L5, 0, 0, 0], [L.L1[0] + 1e-6, 0, 0, 0, 0, 0]];
  const prim = N.cr3bpPrimaries(gm1, gm2, a, 0, 'game');
  const parts = rot.map(r => N.fromRotating(r, gm1, gm2, a, 0, 'game'));
  const gms = Float64Array.from([gm1, gm2, 0, 0, 0]);
  const state = Float64Array.from([...prim.flat ? prim.flat() : prim, ...parts.flatMap(p => Array.from(p))]);
  if (!S.ok('Lagrange set-up has 5 states', state.length === 30, `${state.length}`)) return;
  const periods = long ? 50 : 10, h = T / 2000;
  const nb = new NBody(gms, state);
  const C0 = N.cr3bpJacobi(mu, N.toRotating(state.slice(12, 18), gm1, gm2, a, 0, 'game'));
  let maxL4 = 0, maxL5 = 0, leftL1 = null, dC = 0;
  for (let k = 1; k <= periods * 20; k++) {
    const t = k * T / 20;
    nb.advance(t, h, 'yoshida6');
    const ph = n * t;
    const r4 = N.toRotating(nb.state.slice(12, 18), gm1, gm2, a, ph, 'game');
    const r5 = N.toRotating(nb.state.slice(18, 24), gm1, gm2, a, ph, 'game');
    const r1 = N.toRotating(nb.state.slice(24, 30), gm1, gm2, a, ph, 'game');
    maxL4 = Math.max(maxL4, R.dist(r4.slice(0, 3), L.L4));
    maxL5 = Math.max(maxL5, R.dist(r5.slice(0, 3), L.L5));
    if (leftL1 === null && R.dist(r1.slice(0, 3), L.L1) > 0.05) leftL1 = t / T;
    dC = Math.max(dC, Math.abs(N.cr3bpJacobi(mu, r4) - C0));
  }
  S.info('Verda-Pell mass ratio (L4/L5 stable below 0.03852)', mu.toFixed(5));
  S.check(`particle at L4 stays near L4 over ${periods} Pell periods (rotating frame, units of separation)`, 0, maxL4, 1e-3);
  S.check(`particle at L5 stays near L5 over ${periods} Pell periods`, 0, maxL5, 1e-3);
  S.ok('particle 1e-6 off L1 drifts away within 5 periods (L1 is unstable)', leftL1 !== null && leftL1 < 5, leftL1 !== null ? `left after ${leftL1.toFixed(2)} periods` : 'never left');
  S.check('Jacobi constant of the L4 particle, worst change', 0, dC, 1e-9);
  // the same L4 run in the reference, compared after 5 periods
  const refEnd = N.refPropagate(gms, state, 0, 5 * T, { rtol: 1e-12 }).state;
  const g5 = new NBody(gms, state); g5.advance(5 * T, h, 'yoshida6');
  // L4 and L5 only: the L1 particle sits on an unstable equilibrium (growth rate 2.7 per unit time, e^84 over 5
  // periods), so any two correct integrators part company there; that run is judged by the drift check above.
  let worst = 0; for (let i = 2; i < 4; i++) worst = Math.max(worst, R.dist(pos(g5.state, i), pos(refEnd, i)));
  S.check('L4 and L5 particles after 5 periods, game vs reference', 0, worst, 1, { unit: 'm' });
}

// ------------------------------------------------------------------------------------------ 6f table read-back
function readBack(S, long) {
  const { g, rs } = setups(0);
  const span = (long ? 10 : 3) * DAY, sampleDt = 1800;
  const table = bakeEphemeris(g, { t0: 0, t1: span, h: 360, sampleDt });
  // off-sample times (deterministic), never on the grid
  const times = []; for (let k = 0; k < (long ? 100 : 30); k++) times.push((k + 0.37 + 0.26 * Math.sin(k)) * span / (long ? 100 : 30));
  const ref = N.refPropagate(g.gms, rs, 0, span, { rtol: 1e-12, sampleTimes: times });
  const direct = new NBody(g.gms, g.state);
  const w = { moon: 0, planet: 0 }, wd = { moon: 0, planet: 0 };
  for (const smp of ref.samples) {
    direct.advance(smp.t, 360, 'yoshida6');
    for (let i = 0; i < g.ids.length; i++) {
      const k = kind(g, i); if (k === 'star') continue;
      const p = table.posAt(g.ids[i], smp.t);
      w[k] = Math.max(w[k], R.dist(p, relPos(smp.state, i, g.parents[i])));
      wd[k] = Math.max(wd[k], R.dist(p, relPos(direct.state, i, g.parents[i])));
    }
  }
  const days = span / DAY;
  S.check(`baked table (sample every ${sampleDt} s) read between samples vs reference: worst moon`, 0, w.moon, 0.5, { unit: 'm', note: `${times.length} times over ${days} days` });
  S.check('baked table read between samples vs reference: worst planet', 0, w.planet, 0.05, { unit: 'm' });
  S.check('baked table vs the game integrator run straight to the same time: worst moon (interpolation alone)', 0, wd.moon, 0.05, { unit: 'm' });
  S.info('baked table size per simulated year at this spacing', table.byteSize * YEAR / span / 1e6, 'MB');
}

// ------------------------------------------------------------------------------------------ 6g recoil: Verda to Pell
function recoil(S) {
  const verda = sys.byId.verda, pell = sys.byId.pell;
  const r1 = verda.radius + 120e3, vc = R.circularSpeed(verda.gm, r1);
  const w = new World();
  const v = spawn(w, simpleShip(), 'verda', [r1, 0, 0], [0, 0, -vc]);
  const plan = AP.planHohmannToMoon(w, v, SYSTEM.byId.pell);
  if (!S.ok('planner gives the same Verda-to-Pell transfer as group 5b', !!plan)) return;
  const at = R.keplerUV([r1, 0, 0], [0, 0, -vc], verda.gm, plan.node.t);
  const t0 = plan.node.t, ship = { r: at.r, v: R.add(at.v, R.scale(R.unit(at.v), plan.dv)) };
  // patched-conic arrival (reference), for the arrival time and the planned periapsis
  const eph = new R.Ephemeris(sys);
  const pc = R.refPatched(sys, eph, { body: verda, r: ship.r, v: ship.v, t: t0 }, t0 + 4e5, { maxEvents: 1 });
  const ent = pc.events.find(e => e.type === 'enter' && e.to.id === 'pell');
  if (!S.ok('patched conics: the transfer enters the SOI of Pell', !!ent)) return;
  const el = R.stateToElements(ent.r, ent.v, pell.gm);
  // Self-consistent system whose Pell sits where the rails Pell is when the ship arrives: C1 runs Pell's clock 0.9 %
  // faster, so shift its starting mean anomaly by the phase it would gain by then. Everything else is plain C1.
  const tArr = ent.t + 6 * 3600;
  const defs = sys.bodies.map(b => ({ id: b.id, parent: b.parentId, gm: b.gm, orbit: b.elements ? { ...b.elements } : undefined }));
  const pd = defs.find(d => d.id === 'pell');
  const nR = Math.sqrt(verda.gm / pell.elements.a ** 3), nC = Math.sqrt((verda.gm + pell.gm) / pell.elements.a ** 3);
  pd.orbit.M0 -= (nC - nR) * tArr;
  const s = systemFromDefs(defs, t0);
  const iV = s.ids.indexOf('verda'), iP = s.ids.indexOf('pell');
  const shipState = [...R.add(pos(s.state, iV), ship.r), ...R.add(vel(s.state, iV), ship.v)];
  const gms = Float64Array.from([...s.gms, 0]), st0 = Float64Array.from([...s.state, ...shipState]);
  const k = s.ids.length;
  // closest approach to Pell, game and reference, sampled every 20 s then refined by a parabola
  const closest = (stepTo) => {
    let best = { d: Infinity }, prev = [];
    for (let t = t0 + 20; t <= tArr + 6 * 3600; t += 20) {
      const st = stepTo(t);
      const d = R.dist(pos(st, k), pos(st, iP));
      prev.push({ t, d }); if (prev.length > 3) prev.shift();
      if (prev.length === 3 && prev[1].d < prev[0].d && prev[1].d <= prev[2].d && prev[1].d < best.d) {
        const [a, b, c] = prev, den = a.d - 2 * b.d + c.d, x = 0.5 * (a.d - c.d) / den;
        best = { d: b.d - 0.25 * (a.d - c.d) * x, t: b.t + x * 20 };
      }
    }
    return best;
  };
  const nb = new NBody(gms, st0, t0);
  const gBest = closest(t => { nb.advance(t, 20, 'yoshida6'); return nb.state; });
  const times = []; for (let t = t0 + 20; t <= tArr + 6 * 3600; t += 20) times.push(t);
  const ref = N.refPropagate(gms, st0, t0, times[times.length - 1], { rtol: 1e-12, sampleTimes: times });
  let idx = 0; const rBest = closest(() => ref.samples[idx++].state);
  S.info('patched-conic periapsis altitude at Pell (the plan)', (el.rp - pell.radius) / km, 'km');
  S.ok('full n-body (Verda recoils from its moons): the transfer reaches Pell without hitting it', gBest.d > pell.radius, `game periapsis altitude ${((gBest.d - pell.radius) / km).toFixed(1)} km; group 5b shows the no-recoil version hits`);
  S.check('closest approach to Pell, game vs reference', rBest.d, gBest.d, 100, { unit: 'm' });
  S.check('time of closest approach, game vs reference', rBest.t, gBest.t, 1, { unit: 's' });
}

// ------------------------------------------------------------------------------------------ 6h JPL Horizons
function horizons(S, long) {
  const H = JSON.parse(readFileSync(join(HERE, 'fixtures/horizons_ss_2026.json'), 'utf8'));
  const names = Object.keys(H.bodies);
  const gms = Float64Array.from(names.map(n => H.bodies[n].gm_km3s2 * 1e9));
  const state = Float64Array.from(names.flatMap(n => H.bodies[n].state0.map(x => x * 1e3)));
  const iSun = names.indexOf('sun'), iEarth = names.indexOf('earth'), iMoon = names.indexOf('moon');
  const epochs = H.compare_epochs_jd_tdb.map(jd => (jd - H.epoch0_jd_tdb) * DAY);
  const use = long ? epochs : epochs.slice(0, 4);
  const nb = new NBody(gms, state);
  const h = 3600;
  const truthPos = (n, e) => H.bodies[n].pos[e].map(x => x * 1e3);
  // the game integrator against the reference on the same real-system start, 10 years
  {
    const t10 = epochs[3];
    const ref = N.refPropagate(gms, state, 0, t10, { rtol: 1e-12 }).state;
    const g = new NBody(gms, state); g.advance(t10, h, 'yoshida6');
    let worst = 0, wn = ''; names.forEach((n, i) => { const d = R.dist(pos(g.state, i), pos(ref, i)); if (d > worst) { worst = d; wn = n; } });
    S.check(`real Solar System start, 10 years, game (h=${h} s) vs reference: worst body (${wn})`, 0, worst, 1000, { unit: 'm' });
  }
  for (let e = 0; e < use.length; e++) {
    const t = use[e];
    nb.advance(t, h, 'yoshida6');
    const yrs = t / YEAR, at1 = e === 0, at10 = e === 3;     // compare epochs: 360 d, 720 d, 1800 d, 3600 d, ...
    let worstAng = 0, wn = '';
    for (let i = 0; i < names.length; i++) {
      if (i === iSun || i === iMoon) continue;
      const helio = R.sub(pos(nb.state, i), pos(nb.state, iSun));
      const truth = R.sub(truthPos(names[i], e), truthPos('sun', e));
      const ang = R.dist(helio, truth) / R.norm(truth);
      if (ang > worstAng) { worstAng = ang; wn = names[i]; }
      if (at10) S.info(`  ${names[i]}: heliocentric position error vs Horizons after ${yrs.toFixed(1)} years`, R.dist(helio, truth) / km, 'km');
    }
    const geo = R.sub(pos(nb.state, iMoon), pos(nb.state, iEarth));
    const geoT = R.sub(truthPos('moon', e), truthPos('earth', e));
    const moonAng = R.dist(geo, geoT) / R.norm(geoT);
    const label = `after ${yrs.toFixed(1)} years`;
    if (at1) {
      S.check(`point-mass Newtonian Solar System vs JPL Horizons ${label}: worst planet, error / distance from Sun (${wn})`, 0, worstAng, 2e-6, { unit: 'rad' });
      S.check(`Moon about Earth vs Horizons ${label}: error / Earth-Moon distance`, 0, moonAng, 1e-3, { unit: 'rad' });
    } else if (at10) {
      S.check(`point-mass Newtonian Solar System vs JPL Horizons ${label}: worst planet, error / distance from Sun (${wn})`, 0, worstAng, 2e-5, { unit: 'rad' });
      S.info(`Moon about Earth vs Horizons ${label}`, R.dist(geo, geoT) / km, 'km');
    } else {
      S.info(`worst planet vs Horizons ${label} (${wn}), error / distance from Sun`, worstAng, 'rad');
      S.info(`Moon about Earth vs Horizons ${label}`, R.dist(geo, geoT) / km, 'km');
    }
  }
}

export const groups = [
  { name: '6a. N-body core: self-consistent set-up, game vs reference', fast: true, run: S => setup(S) },
  { name: '6b. N-body core: whole system propagation vs reference', fast: true, run: (S, long) => propagation(S, long) },
  { name: '6c. N-body core: conserved quantities', fast: true, run: (S, long) => conservation(S, long) },
  { name: '6d. N-body core: integrator order and time reversal', fast: true, run: (S, long) => orderAndReversal(S, long) },
  { name: '6e. N-body core: Lagrange points', fast: true, run: (S, long) => lagrange(S, long) },
  { name: '6f. N-body core: baked ephemeris table read-back', fast: true, run: (S, long) => readBack(S, long) },
  { name: '6g. N-body core: recoil term, Verda to Pell transfer', fast: false, run: S => recoil(S) },
  { name: '6h. N-body core: real Solar System vs JPL Horizons', fast: true, run: (S, long) => horizons(S, long) },
];
