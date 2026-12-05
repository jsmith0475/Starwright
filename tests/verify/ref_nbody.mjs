// Independent REFERENCE for self-consistent n-body gravity (Starwright verification suite).
//
// Written apart from the game's n-body model and without reading it: NOTHING here imports from js/core. It only uses
// tests/verify/ref.mjs (itself free of game maths) for readSystem() and elementsToState().
//
// Exports (SI units throughout: m, s, m/s, GM in m^3/s^2; state = Float64Array(6N) [x,y,z,vx,vy,vz, ...]):
//   refPropagate(gms, state0, t0, t1, opts)   adaptive 15th-order Gauss-Radau integrator (IAS15 scheme)
//   refAccelerations(gms, state)              direct-sum gravity, per body over all others -> Float64Array(3N)
//   refInitialFromSystem(sys, t)              convention C1 initial conditions from readSystem() data
//   refConserved(gms, state)                  G-scaled E, L, P and the barycentre R
//   cr3bpLagrange, cr3bpJacobi, cr3bpMeanMotion, cr3bpPrimaries, toRotating, fromRotating   (CR3BP helpers)
//   RADAU_NODES                               the Gauss-Radau spacings used by the integrator
//
// Integrator: Everhart's implicit Runge-Kutta-Nystrom method on Gauss-Radau spacings, 15th order, with the
// predictor-corrector convergence test and compensated summation of IAS15, and the IAS15 step-size criterion of
// Pham, Rein & Spiegel (2024):
//   E. Everhart, "An efficient integrator that uses Gauss-Radau spacings", in A. Carusi & G. B. Valsecchi (eds.),
//     Dynamics of Comets: Their Origin and Evolution, IAU Colloq. 83, Reidel 1985, pp. 185-202.
//   H. Rein & D. S. Spiegel, "IAS15: a fast, adaptive, high-order integrator for gravitational dynamics, accurate
//     to machine precision over a billion orbits", MNRAS 446 (2015) 1424-1437 (eqs. 3-10 and section 3).
//   D. Pham, H. Rein & D. S. Spiegel, "Re-evaluating the timestep criterion of IAS15", MNRAS 527 (2024) 2013
//     (the timescale tau^2 = 2|a|^2 / (|a'|^2 + |a||a''|); the factor (7! eps)^(1/7) is as I recall REBOUND
//     applying it, and in any case only sets the step; accuracy is demonstrated by the self-test, not assumed).
// The force over one step is written as a degree-7 polynomial in the step fraction tau through the 8 Radau
// nodes. Its Newton (divided-difference) coefficients g_k come from the forces at the nodes; they are turned into
// ordinary power coefficients B_m by the products prod_{j<k}(tau - h_j), which this file expands itself from the
// typed node values (rather than typing Everhart's derived c, d, r tables). Position and velocity at any tau are
// the exact double and single integrals of that polynomial. The nodes are typed from Everhart (1985) as reproduced
// in Rein & Spiegel (2015) / REBOUND, and the self-test recomputes them as the roots of
// (P_7(x) + P_8(x)) / (1 + x) (Legendre polynomials; Radau rule with the left end fixed, Abramowitz & Stegun 25.4.31).
import { fileURLToPath } from 'node:url';
import { readSystem, elementsToState, keplerUV, integrate, fullNBodyDeriv } from './ref.mjs';

const TAU = 2 * Math.PI;

// ------------------------------------------------------------------------------------------ Gauss-Radau constants
/** Gauss-Radau spacings on [0, 1] (8 nodes, the first fixed at 0). Everhart 1985; Rein & Spiegel 2015. */
export const RADAU_NODES = Object.freeze([
  0.0,
  0.0562625605369221464656521910318,
  0.180240691736892364987579942780,
  0.352624717113169637373907769648,
  0.547153626330555383001448554766,
  0.734210177215410531523210605558,
  0.885320946839095768090359771030,
  0.977520613561287501891174488626,
]);
const H = RADAU_NODES, NS = 8;
// NEWTON[k][m]: coefficient of tau^m in prod_{j<k} (tau - h_j)   (k = 1..7; constant term is 0 since h_0 = 0)
const NEWTON = [[1]];
for (let k = 1; k < NS; k++) {
  const p = NEWTON[k - 1], q = new Array(k + 1).fill(0);
  for (let m = 0; m < p.length; m++) { q[m + 1] += p[m]; q[m] -= H[k - 1] * p[m]; }
  NEWTON.push(q);
}
// DIVW[n][j] = 1 / prod_{i<=n, i != j} (h_j - h_i): divided difference f[h_0..h_n] = sum_j DIVW[n][j] f(h_j)
const DIVW = [[1]];
for (let n = 1; n < NS; n++) {
  const w = [];
  for (let j = 0; j <= n; j++) { let p = 1; for (let i = 0; i <= n; i++) if (i !== j) p *= H[j] - H[i]; w.push(1 / p); }
  DIVW.push(w);
}
const BINOM = [];
for (let m = 0; m < NS; m++) { BINOM.push([]); for (let j = 0; j <= m; j++) BINOM[m].push(j === 0 || j === m ? 1 : BINOM[m - 1][j - 1] + BINOM[m - 1][j]); }

// ------------------------------------------------------------------------------------------ gravity
/**
 * Accelerations (m/s^2) of every body: a_i = sum over the other bodies j with gm_j > 0 of gm_j (r_j - r_i) / |r_j - r_i|^3.
 * Each body's total is accumulated by visiting all other bodies (no pairwise action-reaction bookkeeping).
 * gms: GM per body (0 = test particle). state: Float64Array(6N). out (optional): Float64Array(3N). Returns out.
 */
export function refAccelerations(gms, state, out) {
  const N = gms.length;
  out = out || new Float64Array(3 * N);
  for (let i = 0; i < N; i++) {
    const xi = state[6 * i], yi = state[6 * i + 1], zi = state[6 * i + 2];
    let ax = 0, ay = 0, az = 0;
    for (let j = 0; j < N; j++) {
      const g = gms[j];
      if (j === i || g === 0) continue;
      const dx = state[6 * j] - xi, dy = state[6 * j + 1] - yi, dz = state[6 * j + 2] - zi;
      const r2 = dx * dx + dy * dy + dz * dz;
      const s = g / (r2 * Math.sqrt(r2));
      ax += s * dx; ay += s * dy; az += s * dz;
    }
    out[3 * i] = ax; out[3 * i + 1] = ay; out[3 * i + 2] = az;
  }
  return out;
}
// same, on a positions-only array (3N), used inside the integrator
function accPos(gms, pos, out) {
  const N = gms.length;
  for (let i = 0; i < N; i++) {
    const xi = pos[3 * i], yi = pos[3 * i + 1], zi = pos[3 * i + 2];
    let ax = 0, ay = 0, az = 0;
    for (let j = 0; j < N; j++) {
      const g = gms[j];
      if (j === i || g === 0) continue;
      const dx = pos[3 * j] - xi, dy = pos[3 * j + 1] - yi, dz = pos[3 * j + 2] - zi;
      const r2 = dx * dx + dy * dy + dz * dz;
      const s = g / (r2 * Math.sqrt(r2));
      ax += s * dx; ay += s * dy; az += s * dz;
    }
    out[3 * i] = ax; out[3 * i + 1] = ay; out[3 * i + 2] = az;
  }
}

// ------------------------------------------------------------------------------------------ integrator
/**
 * Propagate an n-body system with the 15th-order Gauss-Radau (IAS15) integrator.
 *   gms     GM per body (m^3/s^2; 0 = massless test particle)
 *   state0  Float64Array(6N) at t0 (not modified)
 *   t0, t1  seconds (t1 < t0 integrates backwards)
 *   opts.rtol        IAS15 precision parameter epsilon (dimensionless, default 1e-9 as recommended by Rein &
 *                    Spiegel): the step is (7! rtol)^(1/7) times the shortest dynamical timescale of any body
 *                    (Pham, Rein & Spiegel 2024 criterion; see the step-size control below). Halving the step
 *                    lowers the truncation error by 2^16, so smaller rtol is a cheap margin; 1e-9 is already near
 *                    round-off for smooth problems. It is NOT a bound on the relative error of the result.
 *   opts.sampleTimes array of times in [t0, t1]: the integrator steps EXACTLY onto each (step clipped, no
 *                    interpolation) and records the state there.
 *   opts.onSample(t, state)  called with a copy of the state at each sample time; when no sampleTimes are given
 *                    it is called after every accepted step instead.
 *   opts.dt0         first trial step (s); default from the closest-pair free-fall time.
 *   opts.maxSteps    safety limit (default 1e8).
 * Returns { state: Float64Array(6N) at t1, t: t1, samples: [{ t, state }], steps, rejected, evals, iterations }.
 */
export function refPropagate(gms, state0, t0, t1, opts = {}) {
  const N = gms.length, M = 3 * N;
  const eps = opts.rtol || 1e-9;
  const maxSteps = opts.maxSteps || 1e8;
  const dir = t1 >= t0 ? 1 : -1;
  const samplesT = (opts.sampleTimes || []).slice().sort((a, b) => dir * (a - b));
  for (const s of samplesT) if ((s - t0) * dir < 0 || (t1 - s) * dir < 0) throw new Error('refPropagate: sample time ' + s + ' outside [t0, t1]');
  const targets = [...samplesT.map(t => ({ t, sample: true })), { t: t1, sample: false }];

  // internal state: positions / velocities with compensated-summation error terms
  const x = new Float64Array(M), v = new Float64Array(M), cx = new Float64Array(M), cv = new Float64Array(M);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) { x[3 * i + c] = state0[6 * i + c]; v[3 * i + c] = state0[6 * i + 3 + c]; }
  const out = () => { const s = new Float64Array(6 * N); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) { s[6 * i + c] = x[3 * i + c]; s[6 * i + 3 + c] = v[3 * i + c]; } return s; };

  const F = []; for (let n = 0; n < NS; n++) F.push(new Float64Array(M));   // forces at the nodes (F[0] = a0)
  const g = []; for (let n = 0; n < NS; n++) g.push(new Float64Array(M));   // Newton coefficients (g[1..7])
  const B = []; for (let n = 0; n < NS; n++) B.push(new Float64Array(M));   // power coefficients (B[1..7]); B[0] = a0
  const xn = new Float64Array(M), d7 = new Float64Array(M);
  let evals = 0, steps = 0, rejected = 0, iterations = 0;

  // first trial step: a small fraction of the shortest pairwise free-fall time
  let dt = opts.dt0 ? Math.abs(opts.dt0) : (() => {
    let tmin = Infinity;
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      const gg = gms[i] + gms[j]; if (gg <= 0) continue;
      const r = Math.hypot(x[3 * j] - x[3 * i], x[3 * j + 1] - x[3 * i + 1], x[3 * j + 2] - x[3 * i + 2]);
      tmin = Math.min(tmin, Math.sqrt(r * r * r / gg));
    }
    return Number.isFinite(tmin) ? 0.01 * tmin : Math.abs(t1 - t0) || 1;
  })();
  dt *= dir;
  let t = t0, haveA0 = false;
  const samples = [];
  if (targets[0].sample && targets[0].t === t0) { /* handled in the loop below */ }

  const toNewton = () => {                     // g from B (back substitution of B_m = sum_{k>=m} NEWTON[k][m] g_k)
    for (let i = 0; i < M; i++) {
      for (let m = NS - 1; m >= 1; m--) {
        let s = B[m][i];
        for (let k = m + 1; k < NS; k++) s -= NEWTON[k][m] * g[k][i];
        g[m][i] = s;
      }
    }
  };
  const posAt = (h, dts) => {                  // positions at step fraction h into xn
    for (let i = 0; i < M; i++) {
      let s = B[7][i] / 72;
      s = s * h + B[6][i] / 56; s = s * h + B[5][i] / 42; s = s * h + B[4][i] / 30;
      s = s * h + B[3][i] / 20; s = s * h + B[2][i] / 12; s = s * h + B[1][i] / 6; s = s * h + F[0][i] / 2;
      xn[i] = x[i] + dts * h * (v[i] + dts * h * s);
    }
  };

  let ti = 0;
  while (ti < targets.length) {
    const target = targets[ti];
    if (target.t === t) {                       // arrived (or a sample at the start time)
      if (target.sample) { const s = out(); samples.push({ t, state: s }); if (opts.onSample) opts.onSample(t, s); }
      ti++; continue;
    }
    if (steps + rejected > maxSteps) throw new Error('refPropagate: maxSteps exceeded at t=' + t);
    // clip onto the target exactly
    let clipped = false, dts = dt;
    if ((t + dts - target.t) * dir >= 0) { dts = target.t - t; clipped = true; }
    if (!haveA0) { accPos(gms, x, F[0]); evals++; haveA0 = true; }
    toNewton();
    let amax = 0;
    for (let i = 0; i < M; i++) amax = Math.max(amax, Math.abs(F[0][i]));
    // predictor-corrector iterations (Gauss-Seidel over the nodes, as in IAS15)
    let pcErr = Infinity, pcPrev = Infinity, it = 0;
    for (; it < 12; it++) {
      for (let n = 1; n < NS; n++) {
        posAt(H[n], dts);
        accPos(gms, xn, F[n]); evals++;
        const w = DIVW[n], cn = NEWTON[n];
        for (let i = 0; i < M; i++) {
          const a0 = F[0][i];
          let gn = 0;
          for (let j = 1; j <= n; j++) gn += w[j] * (F[j][i] - a0);
          const dg = gn - g[n][i];
          g[n][i] = gn;
          for (let m = 1; m <= n; m++) B[m][i] += dg * cn[m];
          if (n === 7) d7[i] = dg;
        }
      }
      let dmax = 0;
      for (let i = 0; i < M; i++) dmax = Math.max(dmax, Math.abs(d7[i]));
      pcPrev = pcErr;
      pcErr = amax > 0 ? dmax / amax : 0;
      if (pcErr < 1e-16) { it++; break; }
      if (it >= 2 && pcErr >= pcPrev) { it++; break; }   // converged to round-off (no further decrease)
    }
    iterations += it;
    // step-size control (Pham, Rein & Spiegel 2024): per body, from the acceleration and its first two time
    // derivatives at the end of the step, tau_i^2 = 2 |a|^2 / (|a'|^2 + |a| |a''|); dt_new = (7! eps)^(1/7) min tau_i.
    // (Everhart's/IAS15-2015 |B_7|/|a| test is NOT used: B_7 is a 7th divided difference of the forces and in
    // barycentric coordinates the round-off of the positions puts a noise floor of ~1e4 x 1e-13 under it, so for
    // small eps the step collapses. The low derivatives below are not noise-dominated.)
    let tmin2 = Infinity;
    for (let b = 0; b < N; b++) {
      let y2 = 0, y3 = 0, y4 = 0;
      for (let c = 0; c < 3; c++) {
        const i = 3 * b + c;
        const a1 = F[0][i] + B[1][i] + B[2][i] + B[3][i] + B[4][i] + B[5][i] + B[6][i] + B[7][i];
        const j1 = B[1][i] + 2 * B[2][i] + 3 * B[3][i] + 4 * B[4][i] + 5 * B[5][i] + 6 * B[6][i] + 7 * B[7][i];
        const s1 = 2 * B[2][i] + 6 * B[3][i] + 12 * B[4][i] + 20 * B[5][i] + 30 * B[6][i] + 42 * B[7][i];
        y2 += a1 * a1; y3 += j1 * j1; y4 += s1 * s1;
      }
      if (y2 === 0) continue;                      // in units of the step: derivatives per tau
      const den = y3 + Math.sqrt(y2 * y4);
      if (den > 0) tmin2 = Math.min(tmin2, 2 * y2 / den);
    }
    let dtNew = Number.isFinite(tmin2) ? dts * Math.sqrt(tmin2) * Math.pow(5040 * eps, 1 / 7) : dts * 4;
    if (!Number.isFinite(dtNew)) dtNew = dts * 0.25;
    const notConverged = !(pcErr < 1e-10);
    if (Math.abs(dtNew) < 0.25 * Math.abs(dts) || notConverged) {
      // reject: retry from the same start with the smaller step; predict B by rescaling tau
      const dtR = notConverged ? dts * 0.5 : dtNew;
      const q = dtR / dts;
      for (let m = 1; m < NS; m++) { const qm = Math.pow(q, m); for (let i = 0; i < M; i++) B[m][i] *= qm; }
      dt = dtR; rejected++;
      if (!(Math.abs(dt) > 1e-14 * Math.max(1, Math.abs(t)))) throw new Error('refPropagate: step size underflow at t=' + t);
      continue;
    }
    // accept: advance with compensated (Kahan) summation
    for (let i = 0; i < M; i++) {
      const sx = F[0][i] / 2 + B[1][i] / 6 + B[2][i] / 12 + B[3][i] / 20 + B[4][i] / 30 + B[5][i] / 42 + B[6][i] / 56 + B[7][i] / 72;
      const sv = F[0][i] + B[1][i] / 2 + B[2][i] / 3 + B[3][i] / 4 + B[4][i] / 5 + B[5][i] / 6 + B[6][i] / 7 + B[7][i] / 8;
      let y = dts * (v[i] + dts * sx) - cx[i], s = x[i] + y; cx[i] = (s - x[i]) - y; x[i] = s;
      y = dts * sv - cv[i]; s = v[i] + y; cv[i] = (s - v[i]) - y; v[i] = s;
    }
    t = clipped ? target.t : t + dts;
    steps++; haveA0 = false;
    if (opts.onSample && !samplesT.length) opts.onSample(t, out());
    // next step: grow by at most 4x over the step just taken (or over the planned step when this one was clipped)
    const base = clipped ? Math.max(Math.abs(dt), Math.abs(dts)) : Math.abs(dts);
    const next = dir * Math.min(Math.abs(dtNew), 4 * base);
    // predict B for the next step by re-expanding the polynomial about the new start (tau_old = 1 + q tau_new)
    const q = next / dts;
    if (q > 0 && q <= 4) {
      for (let i = 0; i < M; i++) {
        for (let j = 1; j < NS; j++) {
          let s = 0;
          for (let m = j; m < NS; m++) s += BINOM[m][j] * B[m][i];
          d7[i] = 0; g[j][i] = s * Math.pow(q, j);     // stash in g temporarily
        }
        for (let j = 1; j < NS; j++) B[j][i] = g[j][i];
      }
    } else {
      for (let m = 1; m < NS; m++) B[m].fill(0);
    }
    dt = next;
  }
  return { state: out(), t: t1, samples, steps, rejected, evals, iterations };
}

// ------------------------------------------------------------------------------------------ conserved quantities
// Neumaier (improved Kahan) summation
function nsum(terms) {
  let s = 0, c = 0;
  for (const x of terms) { const tt = s + x; c += Math.abs(s) >= Math.abs(x) ? (s - tt) + x : (x - tt) + s; s = tt; }
  return s + c;
}
/**
 * G-scaled conserved quantities (gm in place of mass): E = sum 1/2 gm v^2 - sum_{i<j} gm_i gm_j / r_ij  (m^5/s^4),
 * L = sum gm (r x v) (m^5/s^3), P = sum gm v (m^4/s^3), R = sum gm r / sum gm (m, the barycentre).
 */
export function refConserved(gms, state) {
  const N = gms.length, eT = [], L = [[], [], []], P = [[], [], []], Rr = [[], [], []];
  let gsum = 0;
  for (let i = 0; i < N; i++) {
    const m = gms[i]; if (m === 0) continue;
    gsum += m;
    const o = 6 * i, x = state[o], y = state[o + 1], z = state[o + 2], vx = state[o + 3], vy = state[o + 4], vz = state[o + 5];
    eT.push(0.5 * m * (vx * vx + vy * vy + vz * vz));
    L[0].push(m * (y * vz - z * vy)); L[1].push(m * (z * vx - x * vz)); L[2].push(m * (x * vy - y * vx));
    P[0].push(m * vx); P[1].push(m * vy); P[2].push(m * vz);
    Rr[0].push(m * x); Rr[1].push(m * y); Rr[2].push(m * z);
    for (let j = 0; j < i; j++) {
      if (gms[j] === 0) continue;
      const q = 6 * j;
      eT.push(-m * gms[j] / Math.hypot(x - state[q], y - state[q + 1], z - state[q + 2]));
    }
  }
  return { E: nsum(eT), L: L.map(nsum), P: P.map(nsum), R: Rr.map(a => (gsum > 0 ? nsum(a) / gsum : 0)) };
}

// ------------------------------------------------------------------------------------------ convention C1
/**
 * Self-consistent initial conditions (convention C1 of the E2 spec) from readSystem() data at time t (s).
 * Each body's elements give its SUBTREE barycentre relative to its parent's CENTRE with mu = GM(parent) +
 * subtreeGM(body) and M = M0 + n t; bodies are then placed recursively and the whole system is shifted so its
 * barycentre is at rest at the origin. Frame: the game frame of ref.mjs elementsToState (Y up).
 * Returns { ids, gms: Float64Array, state: Float64Array(6N), periods } where periods[i] is null for the root, else
 * { rails: 2 pi sqrt(a^3 / GM(parent)), c1: 2 pi sqrt(a^3 / (GM(parent) + subtreeGM)), rel: (c1 - rails) / rails } (s).
 */
export function refInitialFromSystem(sys, t = 0) {
  const bodies = sys.bodies, N = bodies.length;
  const idx = new Map(bodies.map((b, i) => [b, i]));
  const sub = new Map();
  const subGM = b => { if (!sub.has(b)) sub.set(b, b.gm + b.children.reduce((s, c) => s + subGM(c), 0)); return sub.get(b); };
  const rel = new Map();                              // body -> { r, v } of its subtree barycentre relative to parent centre
  for (const b of bodies) if (b.parent) rel.set(b, elementsToState(b.elements, b.parent.gm + subGM(b), t));
  const pos = new Array(N), vel = new Array(N);
  const place = (b, baryR, baryV) => {                // b's subtree barycentre given -> b's centre, then its children
    const cr = [0, 0, 0], cv = [0, 0, 0];
    for (const c of b.children) { const s = rel.get(c), w = subGM(c) / subGM(b); for (let k = 0; k < 3; k++) { cr[k] += w * s.r[k]; cv[k] += w * s.v[k]; } }
    const r = [0, 1, 2].map(k => baryR[k] - cr[k]), v = [0, 1, 2].map(k => baryV[k] - cv[k]);
    pos[idx.get(b)] = r; vel[idx.get(b)] = v;
    for (const c of b.children) { const s = rel.get(c); place(c, [0, 1, 2].map(k => r[k] + s.r[k]), [0, 1, 2].map(k => v[k] + s.v[k])); }
  };
  for (const root of bodies.filter(b => !b.parent)) place(root, [0, 0, 0], [0, 0, 0]);
  const gms = Float64Array.from(bodies.map(b => b.gm));
  const state = new Float64Array(6 * N);
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) { state[6 * i + k] = pos[i][k]; state[6 * i + 3 + k] = vel[i][k]; }
  // step 5: barycentre at rest at the origin
  const tot = gms.reduce((s, m) => s + m, 0);
  for (let k = 0; k < 3; k++) {
    const R = nsum(Array.from(gms, (m, i) => m * state[6 * i + k])) / tot;
    const V = nsum(Array.from(gms, (m, i) => m * state[6 * i + 3 + k])) / tot;
    for (let i = 0; i < N; i++) { state[6 * i + k] -= R; state[6 * i + 3 + k] -= V; }
  }
  const periods = bodies.map(b => {
    if (!b.parent) return null;
    const a = b.elements.a;
    const rails = TAU * Math.sqrt(a * a * a / b.parent.gm), c1 = TAU * Math.sqrt(a * a * a / (b.parent.gm + subGM(b)));
    return { rails, c1, rel: (c1 - rails) / rails };
  });
  return { ids: bodies.map(b => b.id), gms, state, periods };
}

// ------------------------------------------------------------------------------------------ CR3BP
// Rotating unit frame: primaries on the x axis, mass 1 - mu at (-mu, 0, 0), mass mu at (1 - mu, 0, 0), unit distance
// = separation, unit time = 1 / n, rotation about +z. Inertial frame of toRotating/fromRotating: origin at the
// binary's barycentre, binary in the x-y plane turning counter-clockwise about +z ('xy', default), or the game
// frame of ref.mjs ('game': a standard vector (x, y, z) is (x, z, -y) there, so the binary turns about +Y).

/** mu = gm2 / (gm1 + gm2). */
export const cr3bpMu = (gm1, gm2) => gm2 / (gm1 + gm2);
/** Mean motion n = sqrt((gm1 + gm2) / a^3) (rad/s). */
export const cr3bpMeanMotion = (gm1, gm2, a) => Math.sqrt((gm1 + gm2) / (a * a * a));

function solveBracketed(f, df, lo, hi) {
  // Newton with bisection safeguard on a bracket where f(lo) < 0 < f(hi) (f increasing); to 1e-15 or better
  let x = 0.5 * (lo + hi);
  for (let k = 0; k < 300; k++) {
    const fx = f(x);
    if (fx === 0) return x;
    if (fx > 0) hi = x; else lo = x;
    let xn = x - fx / df(x);
    if (!(xn > lo && xn < hi)) xn = 0.5 * (lo + hi);
    if (Math.abs(xn - x) <= 1e-16 * Math.max(1, Math.abs(xn)) || hi - lo <= 1e-16 * Math.max(1, Math.abs(x))) return xn;
    x = xn;
  }
  return x;
}
/**
 * The five Lagrange points (rotating unit frame). Collinear points from the quintics in gamma = distance to the
 * nearer primary (Szebehely 1967, Theory of Orbits, sec. 4.5; also Murray & Dermott 1999, eqs. 3.82-3.90 in form):
 *   L1 (between):          g^5 - (3-mu) g^4 + (3-2mu) g^3 - mu g^2 + 2mu g - mu = 0,          x = 1 - mu - g
 *   L2 (beyond secondary): g^5 + (3-mu) g^4 + (3-2mu) g^3 - mu g^2 - 2mu g - mu = 0,          x = 1 - mu + g
 *   L3 (beyond primary):   g^5 + (2+mu) g^4 + (1+2mu) g^3 - (1-mu) g^2 - 2(1-mu) g - (1-mu) = 0, x = -mu - g
 * each solved by bracketed Newton; L4/L5 at (1/2 - mu, +-sqrt(3)/2). Returns { L1: [x,y,z], ..., L5 }.
 */
export function cr3bpLagrange(mu) {
  const poly = c => [g => c.reduce((s, a) => s * g + a, 0), g => c.slice(0, -1).reduce((s, a, i) => s * g + a * (c.length - 1 - i), 0)];
  const q1 = poly([1, -(3 - mu), 3 - 2 * mu, -mu, 2 * mu, -mu]);
  const q2 = poly([1, 3 - mu, 3 - 2 * mu, -mu, -2 * mu, -mu]);
  const q3 = poly([1, 2 + mu, 1 + 2 * mu, -(1 - mu), -2 * (1 - mu), -(1 - mu)]);
  // brackets: each quintic is < 0 at g = 0 and > 0 at the upper end, with a single root in between
  const g1 = solveBracketed(q1[0], q1[1], 0, 1), g2 = solveBracketed(q2[0], q2[1], 0, 1), g3 = solveBracketed(q3[0], q3[1], 0, 2);
  const s3 = Math.sqrt(3) / 2;
  return { L1: [1 - mu - g1, 0, 0], L2: [1 - mu + g2, 0, 0], L3: [-mu - g3, 0, 0], L4: [0.5 - mu, s3, 0], L5: [0.5 - mu, -s3, 0] };
}
/** dOmega/dx on the x axis (for checking the collinear points): zero at L1, L2, L3. */
export function cr3bpOmegaX(mu, x) {
  const d1 = x + mu, d2 = x - 1 + mu;
  return x - (1 - mu) * d1 / Math.abs(d1 * d1 * d1) - mu * d2 / Math.abs(d2 * d2 * d2);
}
/** Jacobi constant C = 2 Omega - v^2, Omega = (x^2 + y^2) / 2 + (1 - mu) / r1 + mu / r2; stateRot = [x,y,z,vx,vy,vz]. */
export function cr3bpJacobi(mu, s) {
  const [x, y, z, vx, vy, vz] = s;
  const r1 = Math.hypot(x + mu, y, z), r2 = Math.hypot(x - 1 + mu, y, z);
  return (x * x + y * y) + 2 * (1 - mu) / r1 + 2 * mu / r2 - (vx * vx + vy * vy + vz * vz);
}
const stdToGame = p => [p[0], p[2], -p[1]], gameToStd = p => [p[0], -p[2], p[1]];
/**
 * Inertial states (SI) of the two primaries of a circular binary: separation a (m), phase = angle (rad) of the line
 * from primary 1 to primary 2, measured from +x towards +y ('xy' frame; mapped to the game frame with frame 'game').
 * Returns [s1, s2], each [x,y,z,vx,vy,vz] about the binary's barycentre. phase at time t is phase0 + n t.
 */
export function cr3bpPrimaries(gm1, gm2, a, phase, frame = 'xy') {
  const mu = cr3bpMu(gm1, gm2), n = cr3bpMeanMotion(gm1, gm2, a);
  return [-mu, 1 - mu].map(k => fromRotating([k, 0, 0, 0, 0, 0], gm1, gm2, a, phase, frame));
}
/**
 * Inertial state(s) (SI, barycentre origin; array of 6k numbers) -> rotating unit frame. phase as in cr3bpPrimaries.
 * r' = Rz(-phase) r / a,  v' = Rz(-phase) (v - w x r) / (a n),  w = n z^.
 */
export function toRotating(s, gm1, gm2, a, phase, frame = 'xy') {
  const n = cr3bpMeanMotion(gm1, gm2, a), c = Math.cos(phase), sn = Math.sin(phase);
  const outp = new Array(s.length);
  for (let o = 0; o < s.length; o += 6) {
    let r = [s[o], s[o + 1], s[o + 2]], v = [s[o + 3], s[o + 4], s[o + 5]];
    if (frame === 'game') { r = gameToStd(r); v = gameToStd(v); }
    const u = [v[0] + n * r[1], v[1] - n * r[0], v[2]];               // v - w x r
    outp[o] = (c * r[0] + sn * r[1]) / a; outp[o + 1] = (-sn * r[0] + c * r[1]) / a; outp[o + 2] = r[2] / a;
    outp[o + 3] = (c * u[0] + sn * u[1]) / (a * n); outp[o + 4] = (-sn * u[0] + c * u[1]) / (a * n); outp[o + 5] = u[2] / (a * n);
  }
  return outp;
}
/** Rotating unit frame state(s) -> inertial (SI, barycentre origin). Inverse of toRotating. */
export function fromRotating(s, gm1, gm2, a, phase, frame = 'xy') {
  const n = cr3bpMeanMotion(gm1, gm2, a), c = Math.cos(phase), sn = Math.sin(phase);
  const outp = new Array(s.length);
  for (let o = 0; o < s.length; o += 6) {
    const r = [a * (c * s[o] - sn * s[o + 1]), a * (sn * s[o] + c * s[o + 1]), a * s[o + 2]];
    const u = [a * n * (c * s[o + 3] - sn * s[o + 4]), a * n * (sn * s[o + 3] + c * s[o + 4]), a * n * s[o + 5]];
    let v = [u[0] - n * r[1], u[1] + n * r[0], u[2]];                 // v = u + w x r
    let rr = r;
    if (frame === 'game') { rr = stdToGame(r); v = stdToGame(v); }
    outp[o] = rr[0]; outp[o + 1] = rr[1]; outp[o + 2] = rr[2]; outp[o + 3] = v[0]; outp[o + 4] = v[1]; outp[o + 5] = v[2];
  }
  return outp;
}

// ------------------------------------------------------------------------------------------ self-test
function legendre(n, x) { let p0 = 1, p1 = x; if (n === 0) return 1; for (let k = 2; k <= n; k++) { const p = ((2 * k - 1) * x * p1 - (k - 1) * p0) / k; p0 = p1; p1 = p; } return p1; }
const st6 = (s, i) => Array.from(s.slice(6 * i, 6 * i + 6));
const vsub = (a, b) => a.map((x, i) => x - b[i]);
const vnorm = a => Math.hypot(...a);

function selftest() {
  let fails = 0;
  const check = (name, value, tol, note = '') => {
    const ok = Number.isFinite(value) && Math.abs(value) <= tol;
    if (!ok) fails++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(86)} ${value.toExponential(3).padStart(11)}  tol ${tol.toExponential(0)}${note ? '   # ' + note : ''}`);
  };
  const info = (name, value) => console.log(`INFO  ${name.padEnd(86)} ${value}`);

  // --- Radau nodes: typed values vs roots of (P7 + P8)/(1 + x), mapped to [0, 1]
  {
    const f = x => legendre(7, x) + legendre(8, x);
    let worst = 0;
    for (let k = 1; k < NS; k++) {
      // bracket around the typed node, then bisection to the root (independent of the typed digits beyond 1e-3)
      let lo = 2 * H[k] - 1 - 1e-3, hi = 2 * H[k] - 1 + 1e-3;
      if (f(lo) * f(hi) > 0) { worst = Infinity; break; }
      for (let i = 0; i < 200; i++) { const m = 0.5 * (lo + hi); if (f(lo) * f(m) <= 0) hi = m; else lo = m; }
      worst = Math.max(worst, Math.abs((0.5 * (lo + hi) + 1) / 2 - H[k]));
    }
    check('Gauss-Radau nodes: typed (Everhart 1985) vs roots of (P7+P8)/(1+x)', worst, 1e-15);
  }

  // --- Kepler: massive centre + test particle, 10 orbits, vs closed-form universal-variable propagation
  const GM = 3.93216e12, a = 1.25e7;
  const T = TAU * Math.sqrt(a ** 3 / GM);
  for (const e of [0, 0.5, 0.9]) {
    const rp = a * (1 - e), vp = Math.sqrt(GM * (1 + e) / rp);
    const s0 = Float64Array.from([0, 0, 0, 0, 0, 0, rp, 0, 0, 0, vp * Math.cos(0.3), vp * Math.sin(0.3)]);
    const ts = [0.37, 2.5, 5.123456, 7.77].map(k => k * T);
    const res = refPropagate([GM, 0], s0, 0, 10 * T, { sampleTimes: ts });
    let worst = 0, worstV = 0;
    for (const sm of [...res.samples, { t: 10 * T, state: res.state }]) {
      const rel = vsub(st6(sm.state, 1), st6(sm.state, 0));
      const k = keplerUV(rel.slice(0, 3), rel.slice(3), GM, sm.t);
      const k0 = keplerUV([rp, 0, 0], [0, vp * Math.cos(0.3), vp * Math.sin(0.3)], GM, sm.t);
      worst = Math.max(worst, vnorm(vsub(rel.slice(0, 3), k0.r)) / a);
      worstV = Math.max(worstV, vnorm(vsub(rel.slice(3), k0.v)) / Math.sqrt(GM / a));
      void k;
    }
    check(`Kepler e=${e}: 10 orbits incl. 4 exact sample times, |dr|/a vs keplerUV`, worst, 1e-10, `${res.steps} steps, ${res.rejected} rejected, ${res.evals} force evals`);
    check(`Kepler e=${e}: same, |dv|/v_circ`, worstV, 1e-10);
  }
  // two massive bodies: relative motion is Kepler with mu = gm1 + gm2; barycentre moves uniformly
  {
    const g1 = GM, g2 = 0.3 * GM, e = 0.5, mu = g1 + g2, rp = a * (1 - e), vp = Math.sqrt(mu * (1 + e) / rp);
    const Tm = TAU * Math.sqrt(a ** 3 / mu), f2 = g1 / mu, f1 = g2 / mu;
    const vb = [10, -20, 5];
    const s0 = Float64Array.from([-f1 * rp, 0, 0, vb[0], vb[1] - f1 * vp, vb[2], f2 * rp, 0, 0, vb[0], vb[1] + f2 * vp, vb[2]]);
    const res = refPropagate([g1, g2], s0, 0, 10 * Tm);
    const rel = vsub(st6(res.state, 1), st6(res.state, 0));
    const k = keplerUV([rp, 0, 0], [0, vp, 0], mu, 10 * Tm);
    check('two massive bodies (gm2 = 0.3 gm1), e=0.5, 10 orbits: relative |dr|/a vs keplerUV(gm1+gm2)', vnorm(vsub(rel.slice(0, 3), k.r)) / a, 1e-10);
    const c = refConserved([g1, g2], res.state), c0 = refConserved([g1, g2], s0);
    check('  barycentre after 10 orbits vs uniform motion, |dR| / a', vnorm(vsub(c.R, vb.map(x => x * 10 * Tm))) / a, 1e-12);
  }

  // --- energy over 100 orbits (two massive bodies, e = 0.5) and a hierarchical triple
  {
    const g1 = GM, g2 = 0.3 * GM, e = 0.5, mu = g1 + g2, rp = a * (1 - e), vp = Math.sqrt(mu * (1 + e) / rp);
    const Tm = TAU * Math.sqrt(a ** 3 / mu), f2 = g1 / mu, f1 = g2 / mu;
    const s0 = Float64Array.from([-f1 * rp, 0, 0, 0, -f1 * vp, 0, f2 * rp, 0, 0, 0, f2 * vp, 0]);
    let worst = 0;
    const E0 = refConserved([g1, g2], s0).E;
    const t0w = Date.now();
    const res = refPropagate([g1, g2], s0, 0, 100 * Tm, { sampleTimes: Array.from({ length: 100 }, (_, i) => (i + 0.5) * Tm), onSample: (t, s) => { worst = Math.max(worst, Math.abs(refConserved([g1, g2], s).E / E0 - 1)); } });
    const c = refConserved([g1, g2], res.state), c0 = refConserved([g1, g2], s0);
    check('energy, two massive bodies e=0.5, 100 orbits: max |dE/E| (101 samples)', Math.max(worst, Math.abs(c.E / E0 - 1)), 1e-12, `${res.steps} steps, ${Date.now() - t0w} ms`);
    check('  angular momentum |dL|/|L|', vnorm(vsub(c.L, c0.L)) / vnorm(c0.L), 1e-12);
  }
  // hierarchical triple: star, planet, moon (Starwright-like numbers), 100 planet orbits; also vs the GBS reference
  {
    const gs = 1.2e18, gp = 3.93216e12, gmn = 7.056e10, ap = 1.36e10, am = 1.25e7;
    const vp = Math.sqrt((gs + gp + gmn) / ap), vm = Math.sqrt((gp + gmn) / am);
    const wp = gmn / (gp + gmn);
    const s0 = Float64Array.from([0, 0, 0, 0, 0, 0, ap - wp * am, 0, 0, 0, vp - wp * vm, 0, ap + (1 - wp) * am, 0, 0, 0, vp + (1 - wp) * vm, 0]);
    const gms = [gs, gp, gmn];
    const Tp = TAU * Math.sqrt(ap ** 3 / gs);
    // self-convergence over 2 planet orbits (~130 moon orbits): rtol 1e-9 vs 1e-13. (ref.mjs's GBS is NOT used here:
    // its per-step tolerance is relative to the absolute heliocentric components, ~1.4 mm per step at 1.36e10 m,
    // and over 130 moon orbits it wanders by metres to hundreds of metres with its settings; see the report.)
    const t0w = Date.now();
    const lo = refPropagate(gms, s0, 0, 2 * Tp, { rtol: 1e-9 });
    const tMine = Date.now() - t0w;
    const hi = refPropagate(gms, s0, 0, 2 * Tp, { rtol: 1e-13 });
    const dmoon = vnorm(vsub(vsub(st6(lo.state, 2), st6(lo.state, 1)).slice(0, 3), vsub(st6(hi.state, 2), st6(hi.state, 1)).slice(0, 3))) / am;
    check('triple (star, planet, moon), 2 planet orbits (130 moon orbits): moon-planet vector, rtol 1e-9 vs 1e-13, /a_moon', dmoon, 1e-8, `${lo.steps} vs ${hi.steps} steps, ${tMine} ms`);
    const E0 = refConserved(gms, s0).E;
    const r100 = refPropagate(gms, s0, 0, 20 * Tp);
    check('triple, 20 planet orbits (1300 moon orbits): |dE/E|', Math.abs(refConserved(gms, r100.state).E / E0 - 1), 1e-12, `${r100.steps} steps`);
  }

  // --- vs the GBS reference (ref.mjs integrate + fullNBodyDeriv) on a well-scaled 3-body case: star and two
  //     interacting planets (mass ratios 1e-3 and 3e-4, eccentric, inclined), 10 orbits of the outer planet
  {
    const AU = 1.496e11, gs = 1.32712e20, gms = [gs, 1e-3 * gs, 3e-4 * gs];
    const k1 = elementsToState({ a: AU, e: 0.05, i: 1, lan: 10, argp: 20, M0: 0.3 }, gs * 1.001, 0);
    const k2 = elementsToState({ a: 1.6 * AU, e: 0.1, i: 3, lan: 50, argp: 80, M0: 2.0 }, gs * 1.0003, 0);
    const s0 = Float64Array.from([0, 0, 0, 0, 0, 0, ...k1.r, ...k1.v, ...k2.r, ...k2.v]);
    const T2 = TAU * Math.sqrt((1.6 * AU) ** 3 / gs);
    const t0w = Date.now();
    const mine = refPropagate(gms, s0, 0, 10 * T2);
    const tMine = Date.now() - t0w;
    const y = Float64Array.from(s0);
    const t1w = Date.now();
    integrate(fullNBodyDeriv(gms), y, 0, 10 * T2, { rtol: 1e-14, atol: 1e-9, h0: T2 / 200 });
    const tG = Date.now() - t1w;
    let worst = 0;
    for (const b of [1, 2]) worst = Math.max(worst, vnorm(vsub(vsub(st6(mine.state, b), st6(mine.state, 0)).slice(0, 3), vsub(st6(y, b), st6(y, 0)).slice(0, 3))) / AU);
    check('star + 2 interacting planets, 10 outer orbits: heliocentric positions vs GBS (rtol 1e-14), /AU', worst, 1e-10, `IAS15 ${mine.steps} steps ${tMine} ms, GBS ${tG} ms`);
    check('  same run: IAS15 |dE/E|', Math.abs(refConserved(gms, mine.state).E / refConserved(gms, s0).E - 1), 1e-12);
  }

  // --- CR3BP
  const mu = 0.001;
  const Lp = cr3bpLagrange(mu);
  {
    let worst = 0;
    for (const k of ['L1', 'L2', 'L3']) worst = Math.max(worst, Math.abs(cr3bpOmegaX(mu, Lp[k][0])));
    check('collinear points (quintic roots): residual of dOmega/dx = 0 at L1, L2, L3', worst, 1e-13);
    const h = Math.cbrt(mu / 3);
    info('L1 / L2 / L3 x for mu=0.001', `${Lp.L1[0].toFixed(15)} / ${Lp.L2[0].toFixed(15)} / ${Lp.L3[0].toFixed(15)}  (Hill estimate 1-mu-h = ${(1 - mu - h).toFixed(6)}, 1-mu+h = ${(1 - mu + h).toFixed(6)})`);
    // round-trip of the frame conversion
    const sr = [0.3, -0.2, 0.05, 0.01, 0.4, -0.02];
    const back = toRotating(fromRotating(sr, 5e14, 2e12, 3e8, 1.234, 'game'), 5e14, 2e12, 3e8, 1.234, 'game');
    check('toRotating(fromRotating(s)) round trip (game frame)', vnorm(vsub(back, sr)), 1e-14);
  }
  // nondimensional binary: gm1 = 1 - mu, gm2 = mu, a = 1 -> n = 1, period 2 pi
  const g1 = 1 - mu, g2 = mu, P = TAU;
  const runCR3BP = (rot0, periods, nSamples) => {
    const [p1, p2] = cr3bpPrimaries(g1, g2, 1, 0);
    const s0 = Float64Array.from([...p1, ...p2, ...fromRotating(rot0, g1, g2, 1, 0)]);
    const out = [];
    const res = refPropagate([g1, g2, 0], s0, 0, periods * P, {
      sampleTimes: Array.from({ length: nSamples }, (_, i) => (i + 1) * periods * P / nSamples),
      onSample: (t, s) => out.push({ t, rot: toRotating(st6(s, 2), g1, g2, 1, t), p2: toRotating(st6(s, 1), g1, g2, 1, t) }),
    });
    return { out, res, s0 };
  };
  {
    const off = [Lp.L4[0] + 0.001 * Lp.L4[0], Lp.L4[1] + 0.001 * Lp.L4[1], 0, 0, 0, 0];   // 0.001 outward from the barycentre
    const C0 = cr3bpJacobi(mu, off);
    const { out, res, s0 } = runCR3BP(off, 50, 2000);
    let dmax = 0, angMin = 180, angMax = 0, cdrift = 0, p2drift = 0;
    for (const o of out) {
      dmax = Math.max(dmax, vnorm(vsub(o.rot.slice(0, 3), Lp.L4)));
      const ang = Math.atan2(o.rot[1], o.rot[0] + mu) * 180 / Math.PI;     // angle seen from the primary, from the secondary's direction
      angMin = Math.min(angMin, ang); angMax = Math.max(angMax, ang);
      cdrift = Math.max(cdrift, Math.abs(cr3bpJacobi(mu, o.rot) - C0) / Math.abs(C0));
      p2drift = Math.max(p2drift, vnorm(vsub(o.p2.slice(0, 3), [1 - mu, 0, 0])));
    }
    check('L4 tadpole, mu=0.001, 0.001 outward offset, 50 periods: max distance from L4 (<0.2)', dmax, 0.2, `angle from secondary ${angMin.toFixed(1)}..${angMax.toFixed(1)} deg; ${res.steps} steps`);
    console.log(`${angMin > 10 && angMax < 170 ? 'PASS' : 'FAIL'}  ${'  tadpole, not horseshoe: angle from the secondary stays within 10..170 deg'.padEnd(86)}`); if (!(angMin > 10 && angMax < 170)) fails++;
    check('  Jacobi constant drift over the L4 run: max |dC/C| (2000 samples)', cdrift, 1e-12);
    check('  secondary stays at (1-mu, 0, 0) in the rotating frame (circular binary)', p2drift, 1e-11);
    const c0 = refConserved([g1, g2, 0], s0), c1 = refConserved([g1, g2, 0], res.state);
    check('  binary energy |dE/E|', Math.abs(c1.E / c0.E - 1), 1e-13);
  }
  {
    const l1 = [Lp.L1[0] + 1e-6, 0, 0, 0, 0, 0];
    const { out } = runCR3BP(l1, 50, 5000);
    const leave = out.find(o => vnorm(vsub(o.rot.slice(0, 3), Lp.L1)) > 0.05);
    const at1 = out.find(o => o.t >= P - 1e-9);
    console.log(`${leave ? 'PASS' : 'FAIL'}  ${'L1 + 1e-6 offset, mu=0.001: leaves (distance from L1 > 0.05) within 50 periods'.padEnd(86)} ${leave ? 'at t = ' + (leave.t / P).toFixed(3) + ' periods' : 'never'}`);
    if (!leave) fails++;
    // linear theory: growth exp(lambda t) with lambda^2 = (c2 - 2 + sqrt(9 c2^2 - 8 c2)) / 2
    const x = Lp.L1[0], c2 = (1 - mu) / Math.abs(x + mu) ** 3 + mu / Math.abs(x - 1 + mu) ** 3;
    const lam = Math.sqrt((c2 - 2 + Math.sqrt(9 * c2 * c2 - 8 * c2)) / 2);
    info('  L1 unstable eigenvalue (linear theory) / distance after 0.25 period', `${lam.toFixed(4)} per time unit / ${vnorm(vsub(out.find(o => o.t >= P / 4 - 1e-9).rot.slice(0, 3), Lp.L1)).toExponential(3)}`);
    void at1;
  }
  {
    // exactly at L4 with zero rotating velocity: an equilibrium; should stay put (bounded by round-off growth)
    const { out } = runCR3BP([...Lp.L4, 0, 0, 0], 50, 200);
    let d = 0; for (const o of out) d = Math.max(d, vnorm(vsub(o.rot.slice(0, 3), Lp.L4)));
    check('particle exactly at L4, 50 periods: max distance from L4', d, 1e-9);
  }
  console.log(fails ? `\n${fails} FAILED` : '\nall self-tests passed');
  return fails;
}

function systemReport() {
  const sys = readSystem();
  const ic = refInitialFromSystem(sys, 0);
  console.log('C1 vs rails periods (rel = (C1 - rails) / rails):');
  console.log('body      parent    rails period (s)   C1 period (s)       rel');
  sys.bodies.forEach((b, i) => {
    const p = ic.periods[i]; if (!p) return;
    console.log(`${b.id.padEnd(9)} ${b.parentId.padEnd(9)} ${p.rails.toFixed(3).padStart(17)}  ${p.c1.toFixed(3).padStart(17)}  ${p.rel.toExponential(4).padStart(12)}`);
  });
  const c0 = refConserved(ic.gms, ic.state);
  console.log(`initial barycentre |R| = ${vnorm(c0.R).toExponential(3)} m, |P|/sum(gm) = ${(vnorm(c0.P) / ic.gms.reduce((s, m) => s + m, 0)).toExponential(3)} m/s`);
  const YEAR = 365.25 * 86400;
  for (const yrs of [1, 10]) {
    const t0w = performance.now();
    const res = refPropagate(ic.gms, ic.state, 0, yrs * YEAR, { rtol: 1e-12 });
    const ms = performance.now() - t0w;
    const c = refConserved(ic.gms, res.state);
    console.log(`${yrs} yr at rtol 1e-12: ${(ms / 1000).toFixed(2)} s wall, ${res.steps} steps (${res.rejected} rejected), ${res.evals} force evals, ` +
      `|dE/E| = ${Math.abs(c.E / c0.E - 1).toExponential(3)}, |dL|/|L| = ${(vnorm(vsub(c.L, c0.L)) / vnorm(c0.L)).toExponential(3)}, |dR| = ${vnorm(vsub(c.R, c0.R)).toExponential(3)} m`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--selftest')) process.exitCode = selftest() ? 1 : 0;
  if (process.argv.includes('--system')) systemReport();
  if (!process.argv.includes('--selftest') && !process.argv.includes('--system')) console.log('usage: node tests/verify/ref_nbody.mjs --selftest [--system]');
}
