// Baked n-body ephemeris: integrate once with NBody, store position and velocity of every body on a uniform time
// grid, read back anywhere in between by Hermite interpolation. Pure simulation (no DOM).
//
// Read-back uses quintic Hermite on each interval with position, velocity and acceleration at both ends. The
// accelerations are not stored: they are recomputed from the stored positions with the same force routine the
// integrator uses (so they are bit-identical to what the integrator saw, and a JSON round trip changes nothing).
// The error of quintic Hermite is about f^(6) dt^6 / 46080, i.e. ~2e-5 a (omega dt)^6 for an orbit of radius a and
// angular rate omega: dt = T/25 gives a few 1e-3 of a metre per 1e7 m of orbit. Cubic Hermite (position, velocity)
// is offered for comparison, error ~ f^(4) dt^4 / 384.
//
// Interpolation is linear in the samples, so positions relative to a parent are interpolated from the sample
// differences directly (identical maths, less round-off).
import { NBody, accelerations, splitMasses, DEFAULT_SCHEME } from './integrator.js';

const FORMAT = 'starwright-nbody-ephemeris';

/**
 * Integrate `sys` ({ ids, parents, gms, state, t? } as returned by systemFromDefs) and sample every body.
 * @param {object} opts { t0 = sys.t, t1, h (max integration step, s), sampleDt (s), scheme = 'yoshida6' }
 *   The interval [t0, t1] is split into ceil((t1 - t0) / sampleDt) equal sample intervals (so the real spacing
 *   `dt` is <= sampleDt), and each into equal integration steps no larger than h.
 * @returns {EphemerisTable} with `.stats` = { steps, wallMs, energyDriftMax, angMomDriftMax }
 */
export function bakeEphemeris(sys, { t0 = sys.t ?? 0, t1, h, sampleDt, scheme = DEFAULT_SCHEME } = {}) {
  if (!(t1 > t0)) throw new Error('bakeEphemeris: need t1 > t0');
  if (!(h > 0) || !(sampleDt > 0)) throw new Error('bakeEphemeris: need h > 0 and sampleDt > 0');
  const start = Date.now();
  const nb = new NBody(sys.gms, sys.state, sys.t ?? 0);
  let steps = 0;
  if (nb.t !== t0) steps += nb.advance(t0, h, scheme);
  const n = nb.n;
  const intervals = Math.ceil((t1 - t0) / sampleDt * (1 - 1e-12));
  const dt = (t1 - t0) / intervals;
  const sub = Math.max(1, Math.ceil(dt / h * (1 - 1e-12)));
  const hs = dt / sub;
  const ns = intervals + 1;
  const pos = new Float64Array(ns * n * 3), vel = new Float64Array(ns * n * 3);
  const E0 = nb.energy();
  const L0 = nb.angularMomentum();
  const L0m = Math.hypot(L0[0], L0[1], L0[2]);
  let dE = 0, dL = 0;
  const record = k => {
    const s = nb.state, o = k * n * 3;
    for (let i = 0; i < n; i++) {
      for (let q = 0; q < 3; q++) { pos[o + 3 * i + q] = s[6 * i + q]; vel[o + 3 * i + q] = s[6 * i + 3 + q]; }
    }
    dE = Math.max(dE, Math.abs((nb.energy() - E0) / E0));
    const L = nb.angularMomentum();
    dL = Math.max(dL, Math.hypot(L[0] - L0[0], L[1] - L0[1], L[2] - L0[2]) / L0m);
  };
  record(0);
  for (let k = 1; k < ns; k++) {
    for (let j = 0; j < sub; j++) nb.step(hs, scheme);
    nb.t = k === ns - 1 ? t1 : t0 + k * dt;
    steps += sub;
    record(k);
  }
  const table = new EphemerisTable({
    ids: sys.ids, parents: sys.parents, gms: nb.gms, t0, dt, count: ns, pos, vel,
    meta: { scheme, h: hs, sampleDt: dt },
  });
  table.stats = { steps, wallMs: Date.now() - start, energyDriftMax: dE, angMomDriftMax: dL };
  return table;
}

// basis of quintic Hermite on [0, 1]: value form, relative to p0 (H0 + H5 = 1)
function quintic(s, p0, v0, a0, p1, v1, a1, D, wantVel) {
  const s2 = s * s, s3 = s2 * s, s4 = s3 * s, s5 = s4 * s;
  if (!wantVel) {
    const h1 = s - 6 * s3 + 8 * s4 - 3 * s5;
    const h2 = 0.5 * s2 - 1.5 * s3 + 1.5 * s4 - 0.5 * s5;
    const h3 = 0.5 * s3 - s4 + 0.5 * s5;
    const h4 = -4 * s3 + 7 * s4 - 3 * s5;
    const h5 = 10 * s3 - 15 * s4 + 6 * s5;
    return p0 + h5 * (p1 - p0) + D * (h1 * v0 + h4 * v1) + D * D * (h2 * a0 + h3 * a1);
  }
  const d1 = 1 - 18 * s2 + 32 * s3 - 15 * s4;
  const d2 = s - 4.5 * s2 + 6 * s3 - 2.5 * s4;
  const d3 = 1.5 * s2 - 4 * s3 + 2.5 * s4;
  const d4 = -12 * s2 + 28 * s3 - 15 * s4;
  const d5 = 30 * s2 - 60 * s3 + 30 * s4;
  return d5 * (p1 - p0) / D + d1 * v0 + d4 * v1 + D * (d2 * a0 + d3 * a1);
}

function cubic(s, p0, v0, p1, v1, D, wantVel) {
  const s2 = s * s, s3 = s2 * s;
  if (!wantVel) return p0 + (3 * s2 - 2 * s3) * (p1 - p0) + D * ((s - 2 * s2 + s3) * v0 + (s3 - s2) * v1);
  return (6 * s - 6 * s2) * (p1 - p0) / D + (1 - 4 * s + 3 * s2) * v0 + (3 * s2 - 2 * s) * v1;
}

function emit(out, x, y, z) {
  if (out === undefined || out === null) return [x, y, z];
  if (typeof out.set === 'function' && !ArrayBuffer.isView(out)) return out.set(x, y, z);
  out[0] = x; out[1] = y; out[2] = z;
  return out;
}

export class EphemerisTable {
  /**
   * @param {object} d { ids, parents (index per body, -1 for the root), gms, t0, dt, count, pos, vel, meta? }
   *   pos, vel: Float64Array(count * N * 3), sample k body i at [(k*N + i)*3 + 0..2]; barycentric.
   */
  constructor({ ids, parents, gms, t0, dt, count, pos, vel, meta = {} }) {
    this.ids = ids.slice();
    this.n = ids.length;
    this.parents = Int32Array.from(parents);
    this.gms = Float64Array.from(gms);
    this.t0 = t0;
    this.dt = dt;
    this.count = count;
    this.t1 = t0 + (count - 1) * dt;
    this.pos = pos;
    this.vel = vel;
    this.meta = meta;
    /** 'quintic' (default) or 'cubic' */
    this.method = 'quintic';
    /** false: reading outside [t0, t1] throws a RangeError; true: clamps to the end */
    this.clamp = false;
    this._index = new Map(this.ids.map((id, k) => [id, k]));
    if (pos.length !== count * this.n * 3 || vel.length !== pos.length) throw new Error('EphemerisTable: bad array sizes');
    // accelerations, recomputed from the positions with the integrator's own force routine
    const { massive, massless } = splitMasses(this.gms);
    this.acc = new Float64Array(pos.length);
    const N3 = this.n * 3;
    for (let k = 0; k < count; k++) {
      accelerations(this.gms, pos.subarray(k * N3, (k + 1) * N3), 3, this.acc.subarray(k * N3, (k + 1) * N3), massive, massless);
    }
  }

  /** Bytes of sample data (positions + velocities; accelerations are rebuilt, not stored). */
  get byteSize() { return this.pos.byteLength + this.vel.byteLength; }

  /** Body index from an index, an id string, or a Body object (the engine-seams provider passes the Body). */
  _idx(id) {
    if (id && typeof id === 'object') id = id.id;
    const k = typeof id === 'number' ? id : this._index.get(id);
    if (k === undefined || k < 0 || k >= this.n) throw new Error(`EphemerisTable: unknown body '${id}'`);
    return k;
  }

  _locate(t) {
    if (!(t >= this.t0 && t <= this.t1)) {
      const tol = 1e-9 * this.dt;
      if (this.clamp || (t >= this.t0 - tol && t <= this.t1 + tol)) t = t < this.t0 ? this.t0 : t > this.t1 ? this.t1 : t;
      else throw new RangeError(`EphemerisTable: t = ${t} outside the baked span [${this.t0}, ${this.t1}]`);
    }
    let k = Math.floor((t - this.t0) / this.dt);
    if (k > this.count - 2) k = this.count - 2;
    if (k < 0) k = 0;
    return { k, s: (t - (this.t0 + k * this.dt)) / this.dt };
  }

  // interpolate body i minus body j (j = -1: barycentric)
  _interp(i, j, t, wantVel, out) {
    const { k, s } = this._locate(t);
    const N3 = this.n * 3, P = this.pos, V = this.vel, A = this.acc, D = this.dt;
    const o0 = k * N3, o1 = o0 + N3;
    const r = [0, 0, 0];
    for (let q = 0; q < 3; q++) {
      const a = 3 * i + q, b = 3 * j + q;
      let p0 = P[o0 + a], v0 = V[o0 + a], a0 = A[o0 + a], p1 = P[o1 + a], v1 = V[o1 + a], a1 = A[o1 + a];
      if (j >= 0) {
        p0 -= P[o0 + b]; v0 -= V[o0 + b]; a0 -= A[o0 + b];
        p1 -= P[o1 + b]; v1 -= V[o1 + b]; a1 -= A[o1 + b];
      }
      r[q] = this.method === 'cubic' ? cubic(s, p0, v0, p1, v1, D, wantVel) : quintic(s, p0, v0, a0, p1, v1, a1, D, wantVel);
    }
    return emit(out, r[0], r[1], r[2]);
  }

  /** Barycentric position of a body at t. `out`: three.js Vector3, array, or omitted (returns a new array). */
  globalPosAt(id, t, out) { return this._interp(this._idx(id), -1, t, false, out); }
  /** Barycentric velocity. */
  globalVelAt(id, t, out) { return this._interp(this._idx(id), -1, t, true, out); }
  /** Position relative to the parent body's centre (zero for the root), like Body.posAt. */
  posAt(id, t, out) {
    const i = this._idx(id), p = this.parents[i];
    return p < 0 ? emit(out, 0, 0, 0) : this._interp(i, p, t, false, out);
  }
  /** Velocity relative to the parent body's centre (zero for the root), like Body.velAt. */
  velAt(id, t, out) {
    const i = this._idx(id), p = this.parents[i];
    return p < 0 ? emit(out, 0, 0, 0) : this._interp(i, p, t, true, out);
  }

  toJSON() {
    return {
      format: FORMAT, version: 1, ids: this.ids, parents: Array.from(this.parents), gms: Array.from(this.gms),
      t0: this.t0, dt: this.dt, count: this.count, meta: this.meta,
      pos: f64ToBase64(this.pos), vel: f64ToBase64(this.vel),
    };
  }

  static fromJSON(j) {
    if (typeof j === 'string') j = JSON.parse(j);
    if (j.format !== FORMAT || j.version !== 1) throw new Error('EphemerisTable.fromJSON: not a version-1 table');
    return new EphemerisTable({
      ids: j.ids, parents: j.parents, gms: j.gms, t0: j.t0, dt: j.dt, count: j.count, meta: j.meta,
      pos: base64ToF64(j.pos), vel: base64ToF64(j.vel),
    });
  }
}

// ------------------------------------------------------------------------------------------ base64 of float64 (little-endian)
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LITTLE = new Uint8Array(new Float64Array([1]).buffer)[7] === 0x3f;

function f64Bytes(a) {
  if (LITTLE) return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const b = new Uint8Array(a.length * 8), dv = new DataView(b.buffer);
  for (let i = 0; i < a.length; i++) dv.setFloat64(8 * i, a[i], true);
  return b;
}

export function f64ToBase64(a) {
  const b = f64Bytes(a);
  const parts = [];
  const CH = 3 * 16384;
  for (let o = 0; o < b.length; o += CH) {
    const end = Math.min(b.length, o + CH);
    let s = '';
    for (let i = o; i < end; i += 3) {
      const x = (b[i] << 16) | ((i + 1 < end ? b[i + 1] : 0) << 8) | (i + 2 < end ? b[i + 2] : 0);
      s += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (i + 1 < end ? B64[(x >> 6) & 63] : '=') + (i + 2 < end ? B64[x & 63] : '=');
    }
    parts.push(s);
  }
  return parts.join('');
}

const DEC = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) DEC[B64.charCodeAt(i)] = i;

export function base64ToF64(str) {
  const clean = str.replace(/[^A-Za-z0-9+/]/g, '');
  const nbytes = Math.floor(clean.length * 3 / 4);
  if (nbytes % 8) throw new Error('base64ToF64: length is not a whole number of float64');
  const b = new Uint8Array(nbytes);
  let j = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = DEC[clean.charCodeAt(i)], c1 = DEC[clean.charCodeAt(i + 1)];
    const c2 = i + 2 < clean.length ? DEC[clean.charCodeAt(i + 2)] : 0, c3 = i + 3 < clean.length ? DEC[clean.charCodeAt(i + 3)] : 0;
    const x = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (j < nbytes) b[j++] = (x >> 16) & 255;
    if (j < nbytes) b[j++] = (x >> 8) & 255;
    if (j < nbytes) b[j++] = x & 255;
  }
  const out = new Float64Array(nbytes / 8);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat64(8 * i, true);
  return out;
}
