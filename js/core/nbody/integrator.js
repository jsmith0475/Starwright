// N-body gravity: fixed-step symmetric symplectic integrators. Pure simulation (no DOM, no three.js needed).
//
// Units SI, any non-rotating Cartesian frame (the game's is Y-up; the maths does not care). Everything is G-scaled:
// a body carries gm = G*m (m^3/s^2) and gm = 0 marks a massless test particle (it feels every massive body, exerts
// nothing). State layout: Float64Array of length 6N, [x0,y0,z0,vx0,vy0,vz0, x1,...].
//
// Schemes are compositions of the kick-drift-kick leapfrog S2(h) = K(h/2) D(h) K(h/2) with symmetric weights,
// S(h) = S2(w_1 h) S2(w_2 h) ... S2(w_s h), w_i = w_{s+1-i}, sum w_i = 1. A symmetric composition of a symmetric,
// symplectic map is itself symmetric (exactly time-reversible in exact arithmetic) and symplectic, so energy errors
// stay bounded (no secular drift) for step sizes that resolve the fastest orbit.
// Adjacent half kicks are merged and the force at the end of a step is reused at the start of the next
// ("first same as last"), so a step of an s-stage scheme costs s force evaluations.
//
// Position, velocity and time updates use compensated (Kahan) summation so long runs are not limited by round-off.

// ------------------------------------------------------------------------------------------ composition weights
// leapfrog, order 2: one stage.
const W2 = [1];

// Order 4: the "triple jump" (Forest & Ruth 1990; Yoshida 1990 eq. 4.4; Suzuki 1990):
// w1 = 1/(2 - 2^(1/3)), w0 = -2^(1/3)/(2 - 2^(1/3)); sequence w1 w0 w1.
const Y4_1 = 1 / (2 - Math.cbrt(2));
const W4 = [Y4_1, 1 - 2 * Y4_1, Y4_1];

// Order 6: H. Yoshida, "Construction of higher order symplectic integrators", Phys. Lett. A 150 (1990) 262-268,
// Table 1, solution A (7 stages). Yoshida prints 15 digits (w1 = -0.117767998417887e1, w2 = 0.235573213359357,
// w3 = 0.784513610477560); the values below are the same roots to more digits (they satisfy the cubic and quintic
// order conditions sum w^3 = sum w^5 = 0 to 4e-16, the 15-digit print only to 5e-14). w0 = 1 - 2 (w1 + w2 + w3).
// Sequence: w3 w2 w1 w0 w1 w2 w3.
const Y6 = [-1.17767998417887100694641568096431573, 0.235573213359358133684793182978534602,
  0.784513610477557263819497633866349876];
const W6 = symmetric(Y6);

// Order 8: Yoshida (1990) Table 2, solution D (15 stages), as printed (15 significant digits). The cubic, quintic
// and septic sums of powers vanish to 4e-14, 5e-13 and 3e-12: an O(1e-14 h^3) perturbation, below round-off at any
// step where an 8th-order method is worth using. Still exactly symmetric, so still reversible and symplectic.
// Sequence: w7 w6 ... w1 w0 w1 ... w7.
const Y8 = [0.102799849391985, -0.196061023297549e1, 0.193813913762276e1, -0.158240635368243,
  -0.144485223686048e1, 0.253693336566229, 0.914844246229740];
const W8 = symmetric(Y8);

/** [w1..wk] (innermost first) -> full symmetric sequence wk..w1 w0 w1..wk with w0 = 1 - 2 sum. */
function symmetric(inner) {
  let s = 0;
  for (const w of inner) s += w;
  const outer = inner.slice().reverse();
  return [...outer, 1 - 2 * s, ...inner];
}

/** Flatten a KDK composition into kick coefficients K[0..s] and drift coefficients D[0..s-1]. */
function flatten(w) {
  const s = w.length;
  const K = new Float64Array(s + 1), D = new Float64Array(s);
  for (let j = 0; j < s; j++) {
    D[j] = w[j];
    K[j] += 0.5 * w[j];
    K[j + 1] += 0.5 * w[j];
  }
  return { K, D, stages: s };
}

export const SCHEMES = {
  leapfrog: { order: 2, ...flatten(W2), weights: W2 },
  yoshida4: { order: 4, ...flatten(W4), weights: W4 },
  yoshida6: { order: 6, ...flatten(W6), weights: W6 },
  yoshida8: { order: 8, ...flatten(W8), weights: W8 },
};
export const DEFAULT_SCHEME = 'yoshida6';

// ------------------------------------------------------------------------------------------ forces
/**
 * Gravitational accelerations. Positions are read from src[i*stride + 0..2] (stride 6 for a state vector,
 * 3 for a bare position list), written to out[i*3 + 0..2]. `massive` / `massless` are index lists (gm != 0 / gm = 0).
 * Pairs of massless particles are skipped; massless particles feel every massive body.
 */
export function accelerations(gms, src, stride, out, massive, massless) {
  const n = gms.length;
  out.fill(0, 0, 3 * n);
  const nm = massive.length;
  for (let a = 0; a < nm; a++) {
    const i = massive[a], oi = i * stride, gi = gms[i];
    const xi = src[oi], yi = src[oi + 1], zi = src[oi + 2];
    let axi = 0, ayi = 0, azi = 0;
    for (let b = a + 1; b < nm; b++) {
      const j = massive[b], oj = j * stride;
      const dx = src[oj] - xi, dy = src[oj + 1] - yi, dz = src[oj + 2] - zi;
      const r2 = dx * dx + dy * dy + dz * dz;
      const inv3 = 1 / (r2 * Math.sqrt(r2));
      const gj = gms[j] * inv3, gI = gi * inv3;
      axi += gj * dx; ayi += gj * dy; azi += gj * dz;
      out[3 * j] -= gI * dx; out[3 * j + 1] -= gI * dy; out[3 * j + 2] -= gI * dz;
    }
    out[3 * i] += axi; out[3 * i + 1] += ayi; out[3 * i + 2] += azi;
  }
  for (let c = 0; c < massless.length; c++) {
    const k = massless[c], ok = k * stride;
    const xk = src[ok], yk = src[ok + 1], zk = src[ok + 2];
    let ax = 0, ay = 0, az = 0;
    for (let b = 0; b < nm; b++) {
      const j = massive[b], oj = j * stride;
      const dx = src[oj] - xk, dy = src[oj + 1] - yk, dz = src[oj + 2] - zk;
      const r2 = dx * dx + dy * dy + dz * dz;
      const g = gms[j] / (r2 * Math.sqrt(r2));
      ax += g * dx; ay += g * dy; az += g * dz;
    }
    out[3 * k] = ax; out[3 * k + 1] = ay; out[3 * k + 2] = az;
  }
  return out;
}

/** Index lists of massive (gm != 0) and massless bodies. */
export function splitMasses(gms) {
  const massive = [], massless = [];
  for (let i = 0; i < gms.length; i++) (gms[i] !== 0 ? massive : massless).push(i);
  return { massive: Int32Array.from(massive), massless: Int32Array.from(massless) };
}

// ------------------------------------------------------------------------------------------ the integrator
export class NBody {
  /**
   * @param {Float64Array} gms   G*m per body (0 = massless test particle)
   * @param {Float64Array} state 6N state (copied; the copy is `this.state`)
   * @param {number} t           time of `state`
   */
  constructor(gms, state, t = 0) {
    const n = gms.length;
    if (state.length !== 6 * n) throw new Error(`NBody: state has ${state.length} numbers, expected 6*${n}`);
    this.n = n;
    this.gms = Float64Array.from(gms);
    this.state = Float64Array.from(state);
    this.t = t;
    this._tc = 0;                                   // Kahan compensation of t
    this._alloc(n);
    this._split();
  }

  _alloc(n) {
    this._comp = new Float64Array(6 * n);           // Kahan compensation of the state
    this._shadow = new Float64Array(6 * n);         // state as last written by step(): detects outside edits
    this._acc = new Float64Array(3 * n);
    this._accValid = false;
  }

  _split() {
    const { massive, massless } = splitMasses(this.gms);
    this._massive = massive;
    this._massless = massless;
    this._accValid = false;
  }

  /** Call after editing `gms` or `state` by hand (state edits are also detected automatically). */
  invalidate() {
    this._split();
    this._comp.fill(0);
    this._tc = 0;
  }

  /** Append a massless test particle (e.g. a ship); returns its index. */
  addParticle(state6) {
    const n = this.n + 1;
    const gms = new Float64Array(n); gms.set(this.gms);
    const st = new Float64Array(6 * n); st.set(this.state);
    for (let k = 0; k < 6; k++) st[6 * (n - 1) + k] = state6[k];
    const comp = new Float64Array(6 * n); comp.set(this._comp);
    this.n = n; this.gms = gms; this.state = st;
    const keepT = this._tc;
    this._alloc(n);
    this._comp.set(comp);
    this._shadow.set(st);
    this._tc = keepT;
    this._split();
    return n - 1;
  }

  /** Accelerations at the current positions (3N, a fresh array). */
  accelerations(out = new Float64Array(3 * this.n)) {
    return accelerations(this.gms, this.state, 6, out, this._massive, this._massless);
  }

  // detect outside edits of the state: drop the compensation and the cached force
  _sync() {
    const s = this.state, sh = this._shadow;
    for (let k = 0; k < s.length; k++) {
      if (s[k] !== sh[k]) { this._comp.fill(0); this._accValid = false; return; }
    }
  }

  _kick(c) {
    const s = this.state, cp = this._comp, a = this._acc, n = this.n;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        const idx = 6 * i + 3 + k;
        const y = c * a[3 * i + k] - cp[idx];
        const t = s[idx] + y;
        cp[idx] = (t - s[idx]) - y;
        s[idx] = t;
      }
    }
  }

  _drift(c) {
    const s = this.state, cp = this._comp, n = this.n;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        const idx = 6 * i + k;
        const y = c * s[idx + 3] - cp[idx];
        const t = s[idx] + y;
        cp[idx] = (t - s[idx]) - y;
        s[idx] = t;
      }
    }
  }

  _force() {
    accelerations(this.gms, this.state, 6, this._acc, this._massive, this._massless);
    this._accValid = true;
  }

  /** One step of size h (negative steps go backwards in time). */
  step(h, scheme = DEFAULT_SCHEME) {
    const sc = SCHEMES[scheme];
    if (!sc) throw new Error(`NBody: unknown scheme '${scheme}' (use ${Object.keys(SCHEMES).join(', ')})`);
    this._sync();
    const { K, D, stages } = sc;
    if (!this._accValid) this._force();
    for (let j = 0; j < stages; j++) {
      this._kick(K[j] * h);
      this._drift(D[j] * h);
      this._force();
    }
    this._kick(K[stages] * h);
    // time, compensated
    const y = h - this._tc;
    const t = this.t + y;
    this._tc = (t - this.t) - y;
    this.t = t;
    this._shadow.set(this.state);
    return this;
  }

  /** Advance to exactly t1 in equal steps no larger than |hMax| (works backwards too). Returns the step count. */
  advance(t1, hMax, scheme = DEFAULT_SCHEME) {
    const span = t1 - this.t;
    if (span === 0) return 0;
    const steps = Math.max(1, Math.ceil(Math.abs(span) / Math.abs(hMax)));
    const h = span / steps;
    for (let k = 0; k < steps; k++) this.step(h, scheme);
    this.t = t1;
    this._tc = 0;
    return steps;
  }

  // ---------------------------------------------------------------- conserved quantities (G-scaled, see spec)
  /** E_G = sum 1/2 gm v^2 - sum_{i<j} gm_i gm_j / r_ij (compensated sums). */
  energy() {
    const s = this.state, g = this.gms, m = this._massive;
    let sum = 0, c = 0;
    const add = x => { const y = x - c; const t = sum + y; c = (t - sum) - y; sum = t; };
    for (let a = 0; a < m.length; a++) {
      const i = m[a], o = 6 * i;
      add(0.5 * g[i] * (s[o + 3] * s[o + 3] + s[o + 4] * s[o + 4] + s[o + 5] * s[o + 5]));
    }
    for (let a = 0; a < m.length; a++) {
      const i = m[a], oi = 6 * i;
      for (let b = a + 1; b < m.length; b++) {
        const j = m[b], oj = 6 * j;
        const dx = s[oj] - s[oi], dy = s[oj + 1] - s[oi + 1], dz = s[oj + 2] - s[oi + 2];
        add(-g[i] * g[j] / Math.sqrt(dx * dx + dy * dy + dz * dz));
      }
    }
    return sum;
  }

  /** L_G = sum gm_i (r_i x v_i), as [x, y, z]. */
  angularMomentum() {
    const s = this.state, g = this.gms;
    let lx = 0, ly = 0, lz = 0;
    for (let i = 0; i < this.n; i++) {
      const o = 6 * i, m = g[i];
      if (m === 0) continue;
      const x = s[o], y = s[o + 1], z = s[o + 2], vx = s[o + 3], vy = s[o + 4], vz = s[o + 5];
      lx += m * (y * vz - z * vy); ly += m * (z * vx - x * vz); lz += m * (x * vy - y * vx);
    }
    return [lx, ly, lz];
  }

  /** P_G = sum gm_i v_i, as [x, y, z]. */
  linearMomentum() {
    const s = this.state, g = this.gms;
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i < this.n; i++) {
      const o = 6 * i, m = g[i];
      px += m * s[o + 3]; py += m * s[o + 4]; pz += m * s[o + 5];
    }
    return [px, py, pz];
  }

  /** Barycentre of the massive bodies: { r: [x,y,z], v: [x,y,z] }. */
  barycentre() {
    return barycentreOf(this.gms, this.state);
  }

  /** A copy of `state` shifted so the barycentre of the massive bodies is at rest at the origin. */
  static toBarycentric(gms, state) {
    const { r, v } = barycentreOf(gms, state);
    const out = Float64Array.from(state);
    for (let i = 0; i < gms.length; i++) {
      for (let k = 0; k < 3; k++) { out[6 * i + k] -= r[k]; out[6 * i + 3 + k] -= v[k]; }
    }
    return out;
  }
}

function barycentreOf(gms, s) {
  let M = 0;
  const r = [0, 0, 0], v = [0, 0, 0];
  for (let i = 0; i < gms.length; i++) {
    const m = gms[i];
    if (m === 0) continue;
    M += m;
    for (let k = 0; k < 3; k++) { r[k] += m * s[6 * i + k]; v[k] += m * s[6 * i + 3 + k]; }
  }
  if (M > 0) for (let k = 0; k < 3; k++) { r[k] /= M; v[k] /= M; }
  return { r, v };
}
