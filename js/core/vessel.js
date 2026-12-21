// Starwright live vessel: a rigid body made of parts, with engines, staging, aerodynamics, heating,
// attitude control and ground contact. PURE SIMULATION (three.js maths only) - runs under Node.
//
// Frames (see docs/ARCHITECTURE.md): `pos`/`vel` are the centre of mass relative to the SOI body in a
// non-rotating frame; `q` rotates local (craft axes, +Y = nose) to that frame; `w` is the angular velocity
// in LOCAL axes. A part's world position is  pos + q·(part.pos − com).
// Torque command axes (local): x = pitch, y = roll, z = −yaw.
import { Vector3, Quaternion, Matrix4 } from '../lib/three.module.min.js';
import { partDef, currentPartId, engineThrust, engineIsp, engineNow, rocketMode, PROP_MIX, POOLED_MIX, G0, airRating } from './parts.js';
import { Orbit } from './orbit.js';
import { SYSTEM } from './bodies.js';
import { BOULDERS, bouldersNear, boulderProbe, boulderAt } from './boulders.js';
import { maneuverBasis } from './trajectory.js';
import { Structure, STRUCT } from './structure.js';
import { CHUTE, chuteSpec, chuteDragArea, chuteShape, chuteAddedMass, chuteFillDistance, chuteGate, chuteReach, chuteReefProgress, chuteDisreefLoad, chuteStageSpec, chuteLaw } from './parachute.js';
import { dragRise, bluntness, wakeFraction, newtonWeight, shadowWeight, pitotCp, newtonTable, newtonAt, SHADOW_KEEP, SHADOW_NEAR, SHADOW_FAR, NEWTON_ROWS } from './aero.js';

const SIGMA = 5.670374419e-8;   // W/(m² K⁴), Stefan-Boltzmann
/** Heat capacity of a part's skin per area (J/(m² K)): a share of its dry mass spread over its surface. */
function skinCapacity(d, area, share = TUNING.HEAT_SKIN) {
  const c = share * TUNING.HEAT_CP * d.mass * 1000 / Math.max(area, 1e-3);
  return c < TUNING.HEAT_C_MIN ? TUNING.HEAT_C_MIN : c > TUNING.HEAT_C_MAX ? TUNING.HEAT_C_MAX : c;
}

const TAU = Math.PI * 2;

/** Tuning constants of the flight model (exported so the UI / tests can read them). */
const _pcf = new Float64Array(6), _pcl = [];
let _pcw = new Float64Array(0), _pcA = new Float64Array(0), _pcT = new Float64Array(0), _pcb = new Float64Array(0);
const _pc1 = new Vector3(), _pc2 = new Vector3(), _pcq = new Quaternion();
/** Solve the n x n system A x = b in place (b becomes x): Gaussian elimination with partial pivoting, for a handful of unknowns. */
function solveDense(A, b, n) {
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(A[c * n + c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(A[r * n + c]); if (v > best) { best = v; piv = r; } }
    if (piv !== c) { for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; } const t = b[c]; b[c] = b[piv]; b[piv] = t; }
    const d = A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / d;
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) { let v = b[r]; for (let k = r + 1; k < n; k++) v -= A[r * n + k] * b[k]; b[r] = v / A[r * n + r]; }
}

/** The heating scale the game ships with (TUNING.HEAT_SCALE; Settings can set it to 1, the physical flux). */
export const HEAT_SCALE_GAME = 20;
export const TUNING = {
  DT_MAX: 0.02,              // physics sub-step under thrust / in atmosphere (s)
  DT_COAST: 0.1,             // sub-step while coasting in vacuum under physics warp (s)
  DECOUPLE_IMPULSE: 250,     // N·s of separation impulse per unit of def.decoupler.force
  RING_BORE: 0.72,           // the hole through a separator ring, as a fraction of its radius
  SETTLE_ACCEL: 0.002,       // m/s²: the push along the stack that holds a liquid against its tank's outlet, so that it can be pumped
  SETTLE_PATIENCE: 20,       // s a running pump waits for that push before it gives up
  HOT_STAGE_DELAY: 0.8,      // s a hot-staging ring holds on after the stage above has lit its engines through its vents
  RING_DELAY: 0.5,           // s between a stack separator's two planes: the ring leaves the dropped stage this long after staging
  RING_KICK: 20, RING_LIFT: 1, // m/s the ring is thrown sideways, and off the end of the stage, relative to the two together
  // Heating (docs/HEATING.md). The reference flux is Sutton and Graves' stagnation-point law on a nose of 1 m radius,
  // q_ref = k·sqrt(rho)·v³ with k the constant of the world's gas (body.atmo.heatK). A part meets
  // HEAT_SCALE · q_ref / sqrt(R) · attitude factor · shadow exposure, R its own effective nose radius.
  HEAT_FLUX_K: 1.7415e-4,    // air; other gases in GASES (bodies.js)
  HEAT_SCALE: HEAT_SCALE_GAME,          // the model's one declared departure from physics: heating is this many times the physical flux
  HEAT_MIN_FLUX: 1500,       // W/m² of scaled reference flux: below this nothing heats
  HEAT_FACE_EXP: 1.5,        // a leading face: cos(angle between its normal and the wind) to this power
  HEAT_SIDE: Math.SQRT1_2, HEAT_SIDE_EXP: 1.2,   // a flank or an edge: the swept-cylinder factor (1/sqrt 2)·sin(alpha)^1.2
  HEAT_RADIAL_AX: 0.25,      // a part on the hull's side, with the air running along the hull: it stands in the hull's own layer of slowed air
  HEAT_LEE: 0.03,            // a lee face, and the floor under the shadow exposure
  HEAT_FLAT_R: 3,            // a flat face heats like a nose of this many face radii
  HEAT_TIP_R: 0.3,           // a nose cone's tip radius, as a fraction of its base radius, unless the part states tipR
  HEAT_EDGE_MIN: 0.02,       // m: the smallest effective radius (half the thickness of thin parts and edges)
  HEAT_EMIS: 0.85,           // emissivity of every skin
  HEAT_CP: 900, HEAT_SKIN: 0.2,                  // J/(kg K) and the share of a part's dry mass that is its skin
  HEAT_C_MIN: 4000, HEAT_C_MAX: 40000,           // J/(m² K): limits on a skin's heat capacity per area
  HEAT_AIR_H: 40,            // W/(m² K) at 1 kg/m³: still-air cooling, times sqrt(density)
  ABLATE_TEMP: 2000,         // K: a shield with ablator left holds its face at this
  ABLATE_Q: 1.35e6,          // J/kg: scaled heat carried off per kg of ablator (Q*)
  TILE_TEMP: 2400, TILE_ARC: 120,                // a tiled side (def.tiles): its limit (K) and the arc it covers (degrees)
  AMBIENT_T: 290,
  CAP_PHI: 25,               // a heat shield or capsule base is a spherical cap of this half-angle (degrees) unless the part states capPhi
  BASE_DRAG: 0.25,           // leeward (wake-side) faces add this fraction of their drag area
  MACH_PEAK: 2.0, MACH_HIGH: 1.5,   // drag multiplier at Mach 1.1 and above Mach 2.5 (1 below Mach 0.7)
  FACE_CP: 0.25,             // restoring moment arm of a blunt leading face, in radii per sin(angle of attack)
  FACE_DAMP: 4,              // aerodynamic pitch damping of end faces
  CHUTE_CD: 1.6,             // drag area of a parachute per unit of its part's `area` (the rest of the model: parachute.js)
  CHUTE_MIN_PRESSURE: 0.02,  // atm: canopies stay packed above this altitude
  CHUTE_FAIL: true,          // lines loaded past their rating tear the canopy away
  FIN_LIFT: 1.6,
  FIN_DEFLECT: 0.26,         // rad, control-fin throw
  WHEEL_EC: 0.02,            // EC/s per kN·m of reaction-wheel torque at full command
  RCS_ARM: 0.7,
  EVA_THRUST: 150,           // N, jetpack
  EVA_VE: 4500,              // m/s, jetpack exhaust velocity (≈ 250 m/s of dv)
  EVA_WALK: 1.5,             // m/s
  FLAG_REACH: 0.55,          // m: a flag is planted this far in front of the Pip
  EVA_TURN: 6,               // rad/s: how fast a walking Pip turns to face the way it is going
  EVA_JUMP: 2.2,             // m/s
  EVA_TORQUE: 0.2,           // × the pip part's torque
  CRASH_ALL: 2.2,            // × tolerance: everything is destroyed
  WATER_TOL: 1.5,
  SAS_KP: 1.5, SAS_WMAX: 0.9, SAS_T: 0.15,
  MAX_ANG_ACC: 2.0,          // rad/s²: cap on commanded angular acceleration
  MAX_SPIN: 12,              // rad/s clamp
  // --- second pass: wings
  WING_SLOPE: 3.6,           // lift-curve slope (per rad) of a `wing`
  WING_STALL: 0.28,          // rad (16°): stall angle of a `wing`
  FIN_STALL: 0.45,           // rad: low-aspect fins stall late
  WING_CD0: 0.012,           // profile drag coefficient
  WING_K: 0.07,              // induced drag factor: CD = CD0 + K·CL² (above Mach 1 the larger of this and sqrt(Ma²-1)/4)
  SUPER_SLOPE: 4,            // linear supersonic theory: the lift-curve slope cannot exceed SUPER_SLOPE / sqrt(Ma²-1)
  GRID_FROM: 0.8, GRID_PEAK: 1.0, GRID_TO: 1.3,   // a lattice vane chokes through the speed of sound: between these Mach numbers
  GRID_LIFT_LOSS: 0.4,       //   its lift slope falls by up to this fraction, and
  GRID_DRAG_GAIN: 1.0,       //   its drag rises by up to this fraction, both greatest at GRID_PEAK (a game model of a real effect)
  WING_PLATE: 0.9,           // post-stall flat-plate lift factor: CL = PLATE·sin 2α
  WING_PLATE_CD: 1.8,        // post-stall drag: CD = PLATE_CD·sin²α
  FLAP_MAX: 1.4,             // rad (80°): how far a body flap folds up toward the lee side from flat
  FLAP_REST: 0.7,            // rad: where the flaps sit when nothing is asked of them
  FLAP_RATE: 0.9,            // rad/s: how fast a body flap moves
  FLAP_CN: 1.2,              // flat-plate force coefficient below the speed of sound...
  FLAP_CN_HYPER: 1.8,        // ...and where Newtonian flow has taken over
  FLAP_THROW: 0.8,           // rad of fold a full command adds or takes away
  FLAP_ROLL: 1, FLAP_YAW: 1,   // share of the throw given to roll and to yaw
  FLAP_TRIM_RATE: 0.25,      // rad/s: how fast the resting fold of the fore and aft pairs is walked toward balance
  FLAP_Q_MIN: 40,            // Pa: below this the flaps are left where they are
  BELLY_AOA: 1.22,           // rad (70°): the angle to the air the belly hold flies
  CTRL_DEFLECT: 0.35,        // rad (20°): full throw of a wing control surface
  CTRL_TAU: 0.55,            // effectiveness of a hinged surface (an all-moving fin is 1)
  // --- ground contact
  GROUND_W: 34,              // rad/s: natural frequency of the contact springs (per vessel)
  GROUND_ZETA: 0.85,         // damping ratio of the contact springs
  GROUND_REBOUND: 4,         // × that damping while a point is leaving the ground again
  GROUND_MU: 0.8,            // friction of hull parts on the ground
  LEG_MU: 1.1,
  // --- landing legs: each deployed leg is its own spring and damper (see docs/LANDING_LEGS.md)
  LEG_W: 11,                 // rad/s: natural frequency of a lander on its legs (1.75 Hz). Each leg's spring rate is
                             // mass × LEG_W² / legs down, so the static sag is g / LEG_W² : 7.9 cm on Verda, 1.3 cm on Pell
  LEG_ZETA: 0.3,             // damping ratio while a leg closes ...
  LEG_ZETA_REBOUND: 4,       // ... and while it opens again (an oleo strut lets go slowly: little bounce where gravity is weak)
  LEG_STROKE: 0.3,           // × reach: travel of a leg whose part does not say (`legs.stroke`, m)
  LEG_EASE: 0.15,            // m/s: how fast a leg found under the ground without having been driven there takes up its load
  LEG_BOTTOM_TOL: 0.3,       // × the part's impact tolerance: a leg that reaches the end of its travel still closing faster than this breaks
  STANCE_MIN: 0.04,          // m: loaded contact points spread less than this across their line are a knife edge, not a footprint
  STANCE_NUDGE: 0.002,       // rad/s (× the gravity scale): the push a craft balanced on a knife edge gets once a second
  STANCE_WAIT: 25,           // s: ... and how long it is left unpinned there
  SLEEP_G_REF: 9.6,          // m/s²: below this gravity "quiet enough to pin" is scaled down (things move slowly where gravity is weak)
  FRICTION_RATE: 22,         // 1/s: viscous slope of the friction law below the Coulomb limit
  CONTACT_DT: 0.01,          // s: largest physics step while touching the ground
  WHEEL_BRAKE_MU: 0.45,      // braking force per wheel is at most this × its load (the tyre itself grips to WHEEL_MU)
  WHEEL_DRIVE_MU: 0.7,       // traction control: a motor pushes with at most this × its wheel's load, so where gravity is weak
                             // the same motors do not stand a short rover on its tail
  SLEEP_SPEED: 0.25, SLEEP_SPIN: 0.06, SLEEP_TIME: 1.0,   // a vessel this quiet for this long is pinned ('landed')
  GROUND_SIT_TIME: 0.3,      // s of continuous contact before the situation reads 'landed'
  // --- wheels
  WHEEL_W: 11,               // rad/s: suspension natural frequency
  WHEEL_ZETA: 0.75,
  WHEEL_G_REF: 9.3,          // m/s²: at this gravity or more a wheel behaves as built; below it, see wheelGravityScale
  WHEEL_G_MIN: 0.03,         // ... down to this share of it
  WHEEL_MU: 1.0,
  WHEEL_ROLL: 0.03,          // rolling resistance coefficient
  WHEEL_SIDE_RATE: 14,       // 1/s: lateral grip build-up
  WHEEL_BRAKE_RATE: 20,
  WHEEL_STEER: 0.42,         // rad at standstill
  WHEEL_STEER_SPEED: 14,     // m/s at which the steering angle has halved
  WHEEL_STEER_GRIP: 0.55,    // steering asks for at most this share of the tyres' sideways grip (see the wheel loop in _contact)
  // --- water
  WATER_RHO: 1000,
  BUOY_FILL: 1.0,            // share of a part's geometric volume that displaces water
  BUOY_MIN: 1.8,             // every part displaces at least this × its own mass (sealed, hollow hardware floats)
  WATER_DRAG: 2.2,           // 1/s linear damping of submerged points
  WATER_QDRAG: 0.6,          // 1/m quadratic part
  // --- systems
  LIGHT_EC: 0.04,            // EC/s per lamp
  LAB_RATE: 0.0015,          // lab progress per second per record (× def.lab.rate)
  LAB_EC: 0.4,               // EC/s while a lab is processing
  LAB_BONUS: 0.5,            // extra science fraction a fully processed record is worth
  JET_ALT_EXP: 0.7,
  LADDER_REACH: 1.6,         // m: how close a Pip must be to grab a ladder
  LADDER_SPEED: 0.9,         // m/s climbing
  TRIM_ANGLE: 18 * Math.PI / 180,   // Entry trim: the angle to the airflow a capsule rests at (docs/ENTRY.md)
  TRIM_MAX_SHIFT: 0.5,       // ... and the furthest its ballast can move, in capsule radii
  BANK_RATE: 20 * Math.PI / 180,    // Bank hold: how fast a held roll key turns the commanded bank, rad/s
  STRUCT_FAIL: true,         // joints break when overloaded (docs/STRUCTURE.md); false = loads are still worked out and shown
  AERO_FAIL: true,           // parts over their air rating are torn off (docs/AERO_BREAKUP.md); needs STRUCT_FAIL too
};

export const SAS_MODES = ['hold', 'prograde', 'retrograde', 'normal', 'antinormal', 'radialIn', 'radialOut',
  'maneuver', 'target', 'srfPrograde', 'srfRetrograde', 'up', 'direction',
  'antiTarget', 'relPrograde', 'relRetrograde', 'bankHold', 'belly'];

const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _d = new Vector3(), _e = new Vector3();
const _up = new Vector3(), _ul = new Vector3(), _dir = new Vector3();
const _m4 = new Matrix4();
const _qa = new Quaternion(), _qb = new Quaternion(), _qi = new Quaternion(), _qt = new Quaternion();
const _tw = [0, 0, 0];
const _Lw = new Vector3(), _wb = new Vector3(), _qr = new Quaternion(), _qs = new Quaternion();

// q ← q ⊗ exp(ω·dt/2): turn by the body-frame angular velocity ω for dt.
function turnBy(q, w, dt) {
  const wl2 = w.lengthSq();
  if (!(wl2 > 1e-18)) return q;
  const wl = Math.sqrt(wl2), ha = 0.5 * wl * dt, s = Math.sin(ha) / wl;
  _qs.set(w.x * s, w.y * s, w.z * s, Math.cos(ha));
  return q.multiply(_qs).normalize();
}
// body-frame ω for world angular momentum L at attitude q (diagonal inertia I)
function omegaFrom(L, q, I, out) {
  _qr.copy(q).invert();
  out.copy(L).applyQuaternion(_qr);
  return out.set(out.x / I.x, out.y / I.y, out.z / I.z);
}
const Y_AXIS = new Vector3(0, 1, 0);

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
function hash3(a, b, c) {   // deterministic pseudo-random in [−1, 1]
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 2147483648) - 1;
}
const v3 = o => new Vector3(o.x, o.y, o.z);
const j3 = v => ({ x: v.x, y: v.y, z: v.z });
const defaultCtrl = () => ({ pitch: 0, yaw: 0, roll: 0, throttle: 0, tx: 0, ty: 0, tz: 0, sas: false, sasMode: 'hold', rcs: false,
  brake: false, drive: 0, steer: 0, lights: false });

/** Propellant an engine burns in `mode` (a dual-cycle engine burns another in each): 'solid' | 'xenon' | 'fuel' |
 *  'jet', or a named mix of two liquids ('methalox', 'jetox': PROP_MIX). */
export function engineProp(def, mode = 0) {
  if (!def.engine) return 'fuel';
  const en = engineNow(def, mode), t = en.type;
  if (en.prop) return en.prop;
  return t === 'solid' ? 'solid' : t === 'ion' ? 'xenon' : 'fuel';
}
/** Kilograms of propellant `prop` a part (or a part definition's `res`) can give. For a mix that is what its two
 *  liquids can make together in the mix's proportion: the scarcer one sets it, and the rest of the other stays behind. */
export function propIn(res, prop) {
  const mix = PROP_MIX[prop];
  if (!mix) return res[prop] || 0;
  let a = Infinity;
  for (const k in mix) { const x = (res[k] || 0) / mix[k]; if (x < a) a = x; }
  return a > 1e-9 ? a : 0;
}
/** Take `kg` of propellant `prop` out of `res` (a mix leaves in its proportion). */
export function propTake(res, prop, kg) {
  const mix = PROP_MIX[prop];
  if (!mix) { res[prop] = Math.max(0, (res[prop] || 0) - kg); return; }
  for (const k in mix) res[k] = Math.max(0, (res[k] || 0) - kg * mix[k]);
}
/** Empty `res` of propellant `prop` as far as an engine can: a mix stops at the first liquid to run out. */
function propDrain(res, prop) { if (PROP_MIX[prop]) propTake(res, prop, propIn(res, prop)); else res[prop] = 0; }
// ---- an engine's feed: the tanks of its section. A pooled mix (POOLED_MIX: jet fuel and oxidiser) takes each of its
// liquids from whichever tanks hold it; every other propellant comes out of tanks that hold all of it.
/** Can this part (or a definition's res) feed `prop`? For a pooled mix, holding any one of its liquids is enough. */
export function feedsProp(res, prop) {
  if (POOLED_MIX.has(prop)) { for (const k in PROP_MIX[prop]) if ((res[k] || 0) > 0) return true; return false; }
  return propIn(res, prop) > 0;
}
/** Kilograms of `prop` the tanks can give together (`full`: their capacity instead of what they hold now). */
export function feedAvail(tanks, prop, full = false) {
  if (POOLED_MIX.has(prop)) {
    const mix = PROP_MIX[prop]; let a = Infinity;
    for (const k in mix) { let sum = 0; for (const t of tanks) sum += (full ? t.def.res : t.res)[k] || 0; a = Math.min(a, sum / mix[k]); }
    return a > 1e-9 ? a : 0;
  }
  let sum = 0;
  for (const t of tanks) sum += propIn(full ? t.def.res : t.res, prop);
  return sum;
}
/** Take `kg` of resource `k` from the tanks that hold it, in even shares (a tank that runs dry passes its share on). */
function takeEven(tanks, prop, kg) {
  let rem = kg, n = 0;
  for (const t of tanks) if (propIn(t.res, prop) > 0) n++;
  for (let pass = 0; pass < 4 && rem > 1e-12 && n > 0; pass++) {
    const share = rem / n;
    n = 0;
    for (const t of tanks) {
      const f = propIn(t.res, prop);
      if (f <= 0) continue;
      if (f <= share) { rem -= f; propDrain(t.res, prop); } else { rem -= share; propTake(t.res, prop, share); n++; }
    }
  }
}
/** Take `kg` of `prop` from the tanks (a pooled mix: each liquid in its share, from the tanks that hold it). */
export function feedTake(tanks, prop, kg) {
  if (POOLED_MIX.has(prop)) { const mix = PROP_MIX[prop]; for (const k in mix) takeEven(tanks, k, kg * mix[k]); return; }
  takeEven(tanks, prop, kg);
}
/** Empty the tanks of `prop` as far as an engine can (a mix stops at the first liquid to run out). */
export function feedDrain(tanks, prop) {
  if (POOLED_MIX.has(prop)) feedTake(tanks, prop, feedAvail(tanks, prop));
  else for (const t of tanks) propDrain(t.res, prop);
}
/** Does this body have an atmosphere jets can breathe? */
export function hasOxygen(body) { return !!(body && body.atmo && body.atmo.oxygen); }
/**
 * Thrust multiplier of a jet engine: 0 without oxygen, falls with air density and to zero at `jet.maxAlt`,
 * rises a little with speed and falls to zero at `jet.maxMach`.
 */
export function jetFactor(def, body, alt, mach) {
  if (!hasOxygen(body)) return 0;
  const j = def.engine.jet || {};
  const maxAlt = j.maxAlt || 18000, maxMach = j.maxMach || 2.5;
  if (!(alt < maxAlt)) return 0;
  const sigma = body.density(alt) / 1.22;
  let f = Math.pow(Math.max(sigma, 0), TUNING.JET_ALT_EXP);
  const edge = (maxAlt - alt) / (0.15 * maxAlt);
  if (edge < 1) f *= Math.max(0, edge);
  const x = Math.max(0, mach) / maxMach;
  if (x >= 1) return 0;
  return f * (1 + 1.2 * x) * (1 - x * x);
}
/** Height (m) of the terrain above the reference radius at a body-fixed direction (0 on bodies without relief). */
export function terrainAt(body, dir) {
  if (typeof body.terrainHeight !== 'function') return 0;
  const h = +body.terrainHeight(dir);
  if (body.decks) { const k = body.deckAt(dir); if (k > h) return k; }      // a built deck (the landing barge) stands above it
  return h === h ? h : 0;
}
/** Is there a built deck (not terrain) under this body-fixed direction? */
export function deckUnder(body, dir) { return !!body.decks && body.deckAt(dir) > -Infinity; }
/** Height of the liquid surface of an ocean world (m above the reference radius). */
export function seaLevelOf(body) { return body.ocean ? (body.seaLevel || 0) : -Infinity; }
/** Height of whatever a vessel meets first at a body-fixed direction: the terrain, or the sea over water. */
export function surfaceAt(body, dir) {
  if (typeof body.terrainHeight !== 'function') return 0;
  const h = terrainAt(body, dir);
  return body.ocean && h < (body.seaLevel || 0) ? (body.seaLevel || 0) : h;
}
/** Is there open water at this body-fixed direction? */
export function waterAt(body, dir) {
  if (!body.ocean) return false;
  if (typeof body.terrainHeight === 'function') return terrainAt(body, dir) < (body.seaLevel || 0) - 0.05;
  return !!body.biomeAt(dir).water;
}
const _tp = new Vector3();
function terrainAtPos(body, pos, ut) {
  if (typeof body.terrainHeight !== 'function') return 0;
  return surfaceAt(body, body.inertialToSurfaceDir(_tp.copy(pos).normalize(), ut, _tp));
}
const _bp = { d: 0, nx: 0, ny: 0, nz: 0 }, _bh = { d: 0, nx: 0, ny: 0, nz: 0, b: null };            // a point against a boulder (_contact)
const _rl1 = new Vector3(), _rl2 = new Vector3();   // relief under the contact points (_contact)
const WHEEL_DOWN = new Vector3(0, 0, -1);   // craft axis that points at the ground for wheeled vehicles

/** The lift-curve slope (per rad) a surface keeps at a Mach number: its own below Mach 1, at most 4 / sqrt(Ma² - 1) above. */
export function machSlope(slope, mach) {
  if (!(mach > 1)) return slope;
  const cap = TUNING.SUPER_SLOPE / Math.sqrt(mach * mach - 1);
  return cap < slope ? cap : slope;
}
/**
 * The induced-drag factor K at a Mach number, for a surface whose lift-curve slope there is `slope` (per rad, after the
 * supersonic cap and any choke). Above the speed of sound there is no leading-edge suction, so the drag due to lift is
 * C_L·α = C_L² / slope: K = 1 / slope (never less than WING_K), blended in from WING_K over Mach 1 to 1.2 so nothing
 * jumps. Until 2026-11-25 this was sqrt(Ma² - 1) / 4, one over Ackeret's slope, which is right only where the cap holds:
 * a fin between Mach 1 and 2.7 paid a seventh to a half of its drag due to lift.
 */
export function machInduced(mach, slope = TUNING.SUPER_SLOPE / Math.sqrt(Math.max(mach * mach - 1, 1e-12))) {
  if (!(mach > 1)) return TUNING.WING_K;
  const ks = slope > 0 ? Math.max(TUNING.WING_K, 1 / slope) : TUNING.WING_K;
  let b = (mach - 1) / 0.2; if (b > 1) b = 1;
  b = b * b * (3 - 2 * b);
  return TUNING.WING_K + (ks - TUNING.WING_K) * b;
}
/** How far a lattice vane is into its transonic choke: 0 outside Mach 0.8 to 1.3, 1 at Mach 1.0. */
export function gridChoke(mach) {
  const T = TUNING;
  return mach <= T.GRID_FROM || mach >= T.GRID_TO ? 0 : mach <= T.GRID_PEAK ? (mach - T.GRID_FROM) / (T.GRID_PEAK - T.GRID_FROM) : (T.GRID_TO - mach) / (T.GRID_TO - T.GRID_PEAK);
}

/**
 * Lift and drag coefficients of a wing at angle of attack `a` (rad, any value). Returns [CL, CD].
 * `mach` brings in the supersonic slope cap and drag due to lift, `rise` is the profile-drag multiplier at that Mach
 * number (the slender curve of aero.js), `choke` the lattice vane's transonic choke (gridChoke). The defaults are
 * the low-speed wing.
 */
export function wingCoefficients(a, slope = TUNING.WING_SLOPE, stall = TUNING.WING_STALL, out = [0, 0], mach = 0, rise = 1, choke = 0) {
  const sa = Math.sin(a), ca = Math.cos(a);
  const cd0 = TUNING.WING_CD0 * rise;
  const plateL = TUNING.WING_PLATE * 2 * sa * ca, plateD = cd0 + TUNING.WING_PLATE_CD * sa * sa;
  let K = TUNING.WING_K;
  if (mach > 1) slope = machSlope(slope, mach);
  if (choke > 0) slope *= 1 - TUNING.GRID_LIFT_LOSS * choke;
  if (mach > 1) K = machInduced(mach, slope);
  // attached flow only near α = 0 (or 180° for a wing flying backwards, at half the efficiency)
  let al = a, eff = 1;
  if (ca < 0) { al = a > 0 ? a - Math.PI : a + Math.PI; eff = 0.5; }
  const x = Math.abs(al) / stall;
  // blend: 1 below 0.85·stall → 0 above 1.35·stall
  let w = x <= 0.85 ? 1 : x >= 1.35 ? 0 : 1 - (x - 0.85) / 0.5;
  w = w * w * (3 - 2 * w);
  const cl = slope * eff * al;
  const cd = cd0 + K * cl * cl;
  out[0] = w * cl + (1 - w) * plateL;
  out[1] = w * cd + (1 - w) * plateD;
  if (choke > 0) out[1] *= 1 + TUNING.GRID_DRAG_GAIN * choke;
  return out;
}
const _cf = [0, 0];
const _nw = [0, 0, 0];

/** The drag multiplier of _stepFlight at a Mach number: 1 below 0.7, a peak at 1.1, lower again above 2.5. */
export function machDrag(mach) {
  return mach <= 0.7 ? 1 : mach < 1.1 ? 1 + (mach - 0.7) * 2.5 * (TUNING.MACH_PEAK - 1)
    : mach < 2.5 ? TUNING.MACH_PEAK + (mach - 1.1) / 1.4 * (TUNING.MACH_HIGH - TUNING.MACH_PEAK) : TUNING.MACH_HIGH;
}

/** Range (m) of an antenna part definition (parts without an explicit range reach across the home system). */
export function antennaRange(def) {
  const a = def && def.antenna;
  if (!a) return 0;
  return a.range > 0 ? a.range : 6e7;
}
const _fa = new Vector3(), _fb = new Vector3(), _fc = new Vector3(), _fd = new Vector3(), _fe = new Vector3();
/**
 * Aeroplane-style attitude of a vessel (craft +Y = nose, +Z = top, +X = right wing), all in radians:
 * {pitch (nose above the horizon), heading (0 = north, π/2 = east), roll (right wing down positive),
 *  aoa (angle of attack), slip (sideslip: air from the right positive), track (compass course over the ground),
 *  climb (flight-path angle)}. Angles of the airflow are 0 below 1 m/s.
 */
export function flightAngles(v, out = {}) {
  const pos = v.pos, R = pos.length() || 1;
  const u = _fa.copy(pos).multiplyScalar(1 / R);
  const east = _fb.set(u.z, 0, -u.x);                    // Y × up
  if (east.lengthSq() < 1e-12) east.set(0, 0, -1);
  east.normalize();
  const north = _fc.crossVectors(u, east);
  const f = _fd.set(0, 1, 0).applyQuaternion(v.q);
  out.pitch = Math.asin(clamp(f.dot(u), -1, 1));
  let h = Math.atan2(f.dot(east), f.dot(north));
  out.heading = h < 0 ? h + TAU : h;
  const r = _fe.set(1, 0, 0).applyQuaternion(v.q);
  const ru = r.dot(u);
  f.set(0, 0, 1).applyQuaternion(v.q);                   // top
  out.roll = Math.atan2(-ru, f.dot(u));
  const wy = TAU / v.body.rotPeriod;
  const sx = v.vel.x - wy * pos.z, sy = v.vel.y, sz = v.vel.z + wy * pos.x;
  const sp = Math.sqrt(sx * sx + sy * sy + sz * sz);
  out.speed = sp;
  if (sp > 1) {
    const vz = sx * f.x + sy * f.y + sz * f.z, vx = sx * r.x + sy * r.y + sz * r.z;
    f.set(0, 1, 0).applyQuaternion(v.q);
    const vy = sx * f.x + sy * f.y + sz * f.z;
    out.aoa = Math.atan2(-vz, vy); out.slip = Math.atan2(vx, vy);
    const ve = sx * east.x + sy * east.y + sz * east.z, vn = sx * north.x + sy * north.y + sz * north.z;
    h = Math.atan2(ve, vn);
    out.track = h < 0 ? h + TAU : h;
    out.climb = Math.asin(clamp((sx * u.x + sy * u.y + sz * u.z) / sp, -1, 1));
  } else { out.aoa = 0; out.slip = 0; out.track = out.heading; out.climb = 0; }
  return out;
}
/** Total wing area (m²) that lifts along craft Z (the "wings" of an aeroplane) and its lift-curve slope × area. */
export function wingLoading(v) {
  let area = 0, k = 0;
  for (const p of v.wingParts) { const a = Math.abs(p._tilt ? p._nz : p._ox) * p._wArea; area += a; k += a * Math.min(p._wSlope * p._wStall, 1.4); }
  return { area, clArea: k };
}
/** Level-flight stall speed (m/s) at the vessel's altitude: where full lift just carries the weight. Infinity without wings or air. */
export function stallSpeed(v) {
  const { clArea } = wingLoading(v);
  const rho = v.body.density(Math.max(0, v.altitude || 0));
  if (!(clArea > 0) || !(rho > 0)) return Infinity;
  const R = v.pos.length() || v.body.radius;
  return Math.sqrt(2 * v.mass * (v.body.gm / (R * R)) / (rho * clArea));
}
/** Lifting area (m²) and lift-curve slope (per rad) of a part definition: wings and fins lift, nothing else does. */
export function liftArea(def) { const w = def && (def.wing || def.fin); return w ? (w.area || 0) : 0; }
export function liftSlope(def) { return def && def.wing ? (def.wing.slope || TUNING.WING_SLOPE) : TUNING.FIN_LIFT; }
/** Group names an action can be bound to: custom '1'..'9' and the four named ones. */
/**
 * How a wheeled vehicle is scaled to the gravity it stands in: 1 at Verda-like gravity, g / WHEEL_G_REF below it.
 * Three things follow it, so that a rover handles the same way everywhere instead of being built for one world:
 * the spring rate (× scale: the same static sag, so the wheels can follow the ground), the motor governor
 * (top speed × scale^¾: the speed at which a given bump throws the vehicle clear of the ground goes as √g, and
 * flat out leaves less in hand than a cruise does), and,
 * through each wheel's load, the push its motor may apply (TUNING.WHEEL_DRIVE_MU).
 */
export function wheelGravityScale(g) { return clamp(g / TUNING.WHEEL_G_REF, TUNING.WHEEL_G_MIN, 1); }
/** The fastest a rover should cruise on a body's open ground (m/s), given its speed for Verda-like gravity. */
export function roverCruiseSpeed(body, speed = 8) { return Math.max(1.2, speed * Math.sqrt(wheelGravityScale(body.surfaceG))); }

export const ACTION_GROUPS = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'gear', 'lights', 'brakes', 'abort']);
const ACTION_LABELS = {
  toggleEngine: 'Toggle engine', activateEngine: 'Start engine', shutdownEngine: 'Shut down engine', deployChute: 'Deploy parachute',
  cutChute: 'Cut parachute', decouple: 'Decouple', toggleLegs: 'Toggle leg', toggleGear: 'Toggle landing gear', toggleSolar: 'Toggle panel',
  toggleLight: 'Toggle light', toggleAirbrake: 'Toggle air brake', runExperiment: 'Run experiment', undock: 'Undock',
  engineMode: 'Next engine set', entryTrim: 'Entry trim',
};
/** Can this part shift its centre of mass for a lifting entry? Crewed or probe capsules with a wide base (docs/ENTRY.md). */
export function hasEntryTrim(def) { return !!(def && def.command && def.shape === 'capsule' && def.rBottom > def.rTop * 1.05); }
/** Actions a part of this definition offers to action groups: [{id, label}] (empty for inert parts). */
export function partActions(def) {
  const out = [];
  if (!def) return out;
  const add = id => out.push({ id, label: ACTION_LABELS[id] });
  if (def.engine) { add('toggleEngine'); add('activateEngine'); add('shutdownEngine'); if (def.engine.modes) add('engineMode'); }
  if (def.chute) { add('deployChute'); add('cutChute'); }
  if (def.decoupler) add('decouple');
  if (def.legs) add('toggleLegs');
  if (def.wheel && def.wheel.retract) add('toggleGear');
  if (def.solar && !def.solar.fixed) add('toggleSolar');
  if (def.light) add('toggleLight');
  if (def.airbrake) add('toggleAirbrake');
  if (def.experiment) add('runExperiment');
  if (def.dock) add('undock');
  if (hasEntryTrim(def)) add('entryTrim');
  return out;
}
function cloneGroups(g) {
  const out = {};
  if (g && typeof g === 'object') for (const k in g) if (Array.isArray(g[k])) out[k] = g[k].filter(a => a && a.part !== undefined).map(a => ({ part: a.part, action: a.action || 'toggle' }));
  return out;
}
// 16 points to a ring: between two of them the true circle is 2 % of its radius further out (8 points: 8 %, and a
// craft lying on its side on a slope had 5 cm of a 1.25 m hull in the ground before anything touched).
const RING_N = 16;
const RING_COS = [], RING_SIN = [];
for (let i = 0; i < RING_N; i++) { RING_COS.push(Math.cos(i * TAU / RING_N)); RING_SIN.push(Math.sin(i * TAU / RING_N)); }

function makePart(id, type, pos, rot, sym) {
  const def = partDef(type);
  return {
    id, type, def, pos: new Vector3(pos.x, pos.y, pos.z), rot: rot || 0, links: [], res: { ...def.res },
    ignited: false, flameout: false, mode: 0, deployed: def.chute ? 'stowed' : (def.wheel ? true : false), deployT: 0,
    temp: TUNING.AMBIENT_T, crew: [], sym: sym || 0, destroyed: false, thrust: 0, level: 0, mass: 0,
    pitch: 0, roll: 0,    // optional tilt of a surface part (craft.js "part orientation"): Ry(rot)·Rx(flip)·Rz(pitch)·Rx(roll)
    flip: false,          // true: the part is upside down in craft coords (orientation = yaw(rot) · flipX); set by docking
    dockedTo: null,       // docking ports: id of the port this one is latched to
    truss: null,          // interstage trusses this part carries (Craft.interstages()): [{ side, h, r0, r1, mass }], side = ±1
                          // along the part's OWN axis (+1 = from its top node end), so it survives a change of craft frame
  };
}

const _fq = new Quaternion();
/** Orientation of a part in craft axes: Ry(rot) · Rx(flip ? π : 0) · Rz(pitch) · Rx(roll) (same as craft.js partQuat). */
function partQuatTo(p, out) {
  out.set(0, Math.sin((p.rot || 0) / 2), 0, Math.cos((p.rot || 0) / 2));
  if (p.flip) out.multiply(_fq.set(1, 0, 0, 0));
  if (p.pitch) out.multiply(_fq.set(0, 0, Math.sin(p.pitch / 2), Math.cos(p.pitch / 2)));
  if (p.roll) out.multiply(_fq.set(Math.sin(p.roll / 2), 0, 0, Math.cos(p.roll / 2)));
  return out;
}
const _pq = new Quaternion();

function sasAxis(e, w, alpha, T) {
  if (!(alpha > 1e-7)) return 0;
  const a = Math.abs(e);
  let wd = Math.min(TUNING.SAS_KP * a, Math.sqrt(alpha * a), TUNING.SAS_WMAX);
  if (e < 0) wd = -wd;
  return clamp((wd - w) / (alpha * T), -1, 1);
}

export class Vessel {
  constructor() {
    this.id = 0;
    this.name = 'Vessel';
    this.type = 'ship';
    this.parts = new Map();
    this.stages = [];
    this.stageIndex = 0;
    this.controlId = null;
    this.body = SYSTEM.home;
    this.pos = new Vector3(SYSTEM.home.radius + 100000, 0, 0);
    this.vel = new Vector3();
    this.q = new Quaternion();
    this.w = new Vector3();
    this.landed = false;
    this.splashed = false;
    this.surface = null;          // {dir: Vector3 body-fixed, qRel: Quaternion, h, qTarget?}
    this.onRails = false;
    this.orbit = null;
    this.ctrl = defaultCtrl();
    this.sasTarget = null;        // Quaternion held by SAS 'hold'
    this.sasDir = new Vector3(0, 1, 0);   // inertial direction for sasMode 'direction'
    this.bellyAoa = TUNING.BELLY_AOA;      // commanded angle to the air (rad) for sasMode 'belly'
    this.bellyLift = null; this.bellyNose = null;     // guidance's own lift vector and nose direction for it (bellyAttitude)
    this.bank = 0;                        // commanded bank (rad) for sasMode 'bankHold': 0 = lift up, positive = lift to the right
    this._trim = null;                    // set by _updateMass while a capsule's Entry trim is on
    this.aeroLocal = new Vector3();       // the air force of the last step (N), parachutes apart, in the vessel's own axes
    this.targetId = null;         // body id (string) or vessel id (number); set it with world.setTarget()
    this.targetInfo = null;       // {name, kind, distance, relSpeed, closing, relVel, dir, relPos} refreshed by the World each step
    this.nodes = [];
    this.science = [];
    this.launched = false;        // false until first liftoff ('prelaunch')
    this.launchUt = 0;
    this.dead = false;
    this.sunlit = true;
    // derived
    this.mass = 0; this.com = new Vector3(); this.inertia = new Vector3(1, 1, 1);
    this.thrust = 0; this.maxThrust = 0; this.isp = 0;
    this.altitude = 0; this.radarAlt = 0; this.surfaceVel = new Vector3(); this.airspeed = 0;
    this.verticalSpeed = 0; this.horizontalSpeed = 0; this.orbitalSpeed = 0;
    this.pump = null; this.lastPump = null; this.axialAccel = 0;
    this.dynamicPressure = 0; this.mach = 0; this.gForce = 0; this.heatFlux = 0; this.hotFlux = 0; this.maxTempRatio = 0;
    // the record of the heating in progress, or of the last: peak reference flux (W/m²), the hottest part against its
    // limit, the heat taken by the hottest part (J/m²), ablator lost (kg), and the hottest part now
    this.peakHeatFlux = 0; this.peakTempRatio = 0; this.heatLoad = 0; this.ablated = 0; this.hotPart = null;
    this.situation = 'prelaunch';
    this.apoapsis = 0; this.periapsis = 0; this.period = 0;   // altitudes above the surface (m), s
    this.deltaV = 0; this.stageDeltaV = 0; this.stageInfo = [];
    this.resources = {};
    this.controllable = true;
    this.actuation = new Vector3();   // last torque command (pitch, roll, −yaw) in [−1, 1]
    this.cost = 0;
    this.crewCount = 0;
    this.nodeDv = 0;
    // private caches
    this._list = []; this._engines = []; this._chutes = []; this._fins = []; this._rcs = []; this._solar = [];
    this._legs = []; this._commands = []; this._res = {}; this._cp = []; this._ports = [];
    this._wheel = 0; this._finAuth = new Vector3(); this._rcsAuth = new Vector3(); this._rcsThrust = 0; this._rcsIsp = 240;
    this._baseH = 0; this._bound = 1; this._hot = false; this._stamp = 0; this._orbitStamp = -1;
    this._guideDir = null; this._sasCoast = false; this._dvTimer = 0; this._massDirty = false;
    this._lastSit = null;
    // second pass
    this.grounded = false;        // true while any part touches the ground / water (not pinned)
    this.groundContacts = 0;      // number of contact points pushing right now
    this.wheelsOnGround = 0;
    this.groundSpeed = 0;         // m/s over the ground (horizontal)
    this.sunDir = null;           // inertial unit vector to the star (set by the World); null = straight on every panel
    this.sunScale = 1;            // sunlight intensity relative to the home world's orbit
    this.actionGroups = {};       // { name: [{ part: id, action }] }
    this.commRange = 0; this.commLink = true; this.commDistance = 0;
    this.ctrlAccel = new Vector3();
    this.ladder = null;           // EVA holding a ladder: {vesselId, partId, y} (see World.evaGrab)
    this.launchSite = null;       // 'pad' | 'runway' for a vessel put there by World.launch
    this.stranded = false;        // a contract's castaway pod
    this.released = false;        // let go by the player: no longer kept under full physics far from the active vessel (World.release)
    this.hotDue = null;           // {id, t}: a hot-staging ring that has been told to let go, and the seconds until it does
    this.ringDue = null;          // {id, t}: a separator ring this dropped stage still carries, and the seconds until its second plane fires
    this.program = null;          // name of the guidance program flying this vessel, if one is (World.isTrackable keeps such a vessel loaded)
    this._wings = []; this._wheels = []; this._lights = []; this._brakes = []; this._gens = []; this._labs = []; this._flaps = [];
    this._antennas = []; this._ladders = []; this._pts = []; this._ctlAuth = new Vector3(); this._flaps = []; this._flapTrim = 0;
    this._groundT = 0; this._airT = 99; this._sleepT = 0; this._touched = false; this._gnd = null; this._onWheels = false; this._rollUt = -1e9;
    this._driven = 0; this._impact = 0; this._wake = false;
    this.structure = null;        // joint loads, flex and failure (js/core/structure.js); null for a one-part vessel
  }

  // ------------------------------------------------------------------ construction
  static fromCraft(craft, { crew = [] } = {}) {
    const v = new Vessel();
    v.name = craft.name;
    for (const p of craft.parts) {
      const q = makePart(p.id, p.type, p.pos, p.rot, p.sym);
      if (p.flip) q.flip = true;
      if (Number.isFinite(p.pitch)) q.pitch = p.pitch;
      if (Number.isFinite(p.roll)) q.roll = p.roll;
      v.parts.set(p.id, q);
    }
    if (typeof craft.interstages === 'function') for (const t of craft.interstages()) {
      const q = v.parts.get(t.owner);
      if (q) (q.truss || (q.truss = [])).push({ side: t.dir * (q.flip ? -1 : 1), h: t.h, r0: t.r0, r1: t.r1, mass: t.mass });
    }
    for (const p of craft.parts) {
      if (p.parent === null || p.parent === undefined || !v.parts.has(p.parent)) continue;
      v.parts.get(p.id).links.push(p.parent);
      v.parts.get(p.parent).links.push(p.id);
    }
    v.stages = craft.stages.map(s => s.slice());
    const cp = craft.controlPart;
    v.controlId = cp ? cp.id : (craft.parts[0] ? craft.parts[0].id : null);
    const names = crew.slice();
    for (const p of v.parts.values()) {
      if (p.def.command !== 'crew') continue;
      while (p.crew.length < p.def.crew && names.length) p.crew.push(names.shift());
    }
    for (const p of v.parts.values()) {     // passenger / lab seats fill after the command seats
      if (p.def.command || !(p.def.crew > 0)) continue;
      while (p.crew.length < p.def.crew && names.length) p.crew.push(names.shift());
    }
    v.actionGroups = cloneGroups(craft.actionGroups);
    v._rebuild();
    v._updateMass(false);
    v.updateResources();
    v.estimateDeltaV();
    return v;
  }

  /** A Pip on EVA: a one-part vessel. */
  static makePip(name) {
    const v = new Vessel();
    v.name = name; v.type = 'eva';
    const p = makePart(1, 'pip', { x: 0, y: 0, z: 0 }, 0, 0);
    p.crew.push(name);
    v.parts.set(1, p);
    v.controlId = 1;
    v.launched = true;
    v.ctrl.sas = true;
    v._rebuild();
    v._updateMass(false);
    v.updateResources();
    return v;
  }

  get controlPart() { return this.parts.get(this.controlId) || null; }
  /** Crew names aboard. */
  get crew() { const out = []; for (const p of this._list) for (const n of p.crew) out.push(n); return out; }
  /** Move a crew member to another part of this vessel that has a free seat. → true when moved. */
  transferCrew(name, partId) {
    const to = this.parts.get(partId);
    if (this.dead || !to || !((to.def.crew || 0) > to.crew.length)) return false;
    const from = this._list.find(p => p.crew.includes(name));
    if (!from || from === to) return false;
    from.crew.splice(from.crew.indexOf(name), 1);
    to.crew.push(name);
    return true;
  }
  partWorldPos(part, out = new Vector3()) {
    return out.copy(part.pos).sub(this.com).applyQuaternion(this.q).add(this.pos);
  }

  // ------------------------------------------------------------------ public read-only views (round 2)
  // These arrays are the vessel's live caches: read them, do not mutate them. They are rebuilt whenever the
  // part set changes (staging, explosions, docking, undocking) - watch `structureStamp` to notice that.
  /** Every part, in a stable order: VPart[]. */
  get partList() { return this._list; }
  /** Engines with the tanks that feed them: [{part: VPart, tanks: VPart[]}]. */
  get engines() { return this._engines; }
  /** Landing-leg parts. */
  get legParts() { return this._legs; }
  /** Solar-panel parts. */
  get solarParts() { return this._solar; }
  /** RCS thruster-block parts. */
  get rcsParts() { return this._rcs; }
  /** Parachute parts. */
  get chuteParts() { return this._chutes; }
  /** Command parts (capsules, probe cores, an EVA Pip). */
  get commandParts() { return this._commands; }
  /** Docking ports with an exposed face (free to dock). `port._face` is +1 (faces local +Y) or −1. */
  get dockPorts() { return this._ports; }
  /** Radius (m) of a sphere around the centre of mass that contains the whole vessel. */
  get boundRadius() { return this._bound; }
  /** Radius (m) of the footprint the vessel stands on. */
  get baseRadius() { return this._baseR; }
  /** Height (m) of the centre of mass above the lowest point of the vessel. */
  get baseHeight() { return this._baseH; }
  /** True while any part is warmer than ambient (re-entry heating); see maxTempRatio. */
  get isHot() { return this._hot; }
  /** Counter that changes whenever the PART SET or part geometry changes. Rebuild meshes when it differs. */
  get structureStamp() { return this._struct || 0; }
  /** Counter that changes whenever pos/vel changed (every physics step); cached orbits key off it. */
  get motionStamp() { return this._stamp; }
  /** Total RCS translation thrust (N) with every block firing. */
  get rcsThrust() { return this._rcsThrust; }
  /** Lifting surfaces (parts with `wing` or `fin`). Each has `_defl` (current control deflection, −1…1). */
  get wingParts() { return this._wings; }
  /** Wheels and landing gear (parts with `wheel`). `part.deployed` = gear down; `part._load` (N), `part._steer` (rad), `part._spin` (rad/s). */
  get wheelParts() { return this._wheels; }
  get lightParts() { return this._lights; }
  get airbrakeParts() { return this._brakes; }
  get labParts() { return this._labs; }
  get antennaParts() { return this._antennas; }
  get ladderParts() { return this._ladders; }

  // ------------------------------------------------------------------ topology caches
  _rebuild() {
    const parts = this.parts;
    const list = this._list = [...parts.values()];
    this._engines = []; this._chutes = []; this._fins = []; this._rcs = []; this._solar = []; this._legs = [];
    this._commands = []; this._res = {}; this._ports = [];
    this._wings = []; this._wheels = []; this._lights = []; this._brakes = []; this._gens = []; this._labs = []; this._flaps = [];
    this._antennas = []; this._ladders = [];
    this._struct = (this._struct || 0) + 1;
    let driven = 0, commRange = 0;
    let wheel = 0, cost = 0, crewCount = 0;
    for (const p of list) {   // effective end radii: a flipped part has its ends swapped
      const d = p.def, fl = !!p.flip;
      p._ty = fl ? -1 : 1;
      if (d.attach.stack) { p._rT = fl ? d.rBottom : d.rTop; p._rB = fl ? d.rTop : d.rBottom; }
      if (p.dockedTo !== null && p.dockedTo !== undefined && !(parts.has(p.dockedTo) && p.links.includes(p.dockedTo))) p.dockedTo = null;
    }
    for (const p of list) {
      const d = p.def;
      cost += d.cost;
      crewCount += p.crew.length;
      p.links = p.links.filter(id => parts.has(id));
      for (const k in p.res) (this._res[k] || (this._res[k] = [])).push(p);
      if (d.torque) wheel += d.torque * 1000 * (d.command === 'eva' ? TUNING.EVA_TORQUE : 1);
      if (d.command) this._commands.push(p);
      if (d.chute) this._chutes.push(p);
      if (d.rcs) this._rcs.push(p);
      if (d.solar) this._solar.push(p);
      if (d.legs) this._legs.push(p);
      if (d.wheel) { this._wheels.push(p); if (d.wheel.drive > 0) driven++; }
      if (d.light) this._lights.push(p);
      if (d.airbrake) this._brakes.push(p);
      if (d.flap) this._flaps.push(p);
      if (d.generator || d.rtg) this._gens.push(p);
      if (d.lab || d.shape === 'lab') this._labs.push(p);
      if (d.antenna) { this._antennas.push(p); commRange = Math.max(commRange, antennaRange(d)); }
      if (d.ladder || d.shape === 'ladder') this._ladders.push(p);
      if (d.wing || d.fin) {
        const wg = d.wing || d.fin;
        p._wArea = wg.area || 0;
        p._wSlope = d.wing ? (wg.slope || TUNING.WING_SLOPE) : TUNING.FIN_LIFT;
        p._wStall = d.wing ? (wg.stall || TUNING.WING_STALL) : TUNING.FIN_STALL;
        const c = wg.control;
        p._wCtl = c === true ? 'auto' : (c === 'pitch' || c === 'roll' || c === 'yaw' || c === 'auto') ? c : null;
        p._wTau = d.wing ? (wg.allMoving ? 1 : TUNING.CTRL_TAU) : 1;
        p._defl = 0; p._kp = 0; p._kr = 0; p._ky = 0;
        p._grid = d.variant === 'grid' || !!wg.grid;
        this._wings.push(p);
      }
      p._stack = !!d.attach.stack;
      p._ox = Math.cos(p.rot); p._oz = -Math.sin(p.rot);
      if (d.flap) {
        // a body flap: a plate hinged along the hull. Flat (fold 0) it lies in the plane of the stack axis and its
        // mount direction; folding swings it up toward the lee side (+Z of the vessel; the belly is −Z).
        const lz = 1 - p._oz * p._oz, lx = -p._oz * p._ox, ll = Math.hypot(lx, lz);
        p._flap = ll > 0.2;                      // one mounted on the belly or the back has no lee side to fold to
        p._lx = p._flap ? lx / ll : 0; p._lz = p._flap ? lz / ll : 0;
        p._fA = d.flap.area; p._fSpan = d.rw || Math.sqrt(d.flap.area);
        if (!(p.fold >= 0)) p.fold = TUNING.FLAP_REST;
        p._foldCmd = p.fold; p._fN = 0;
      }
      // air rating (parts.js airRating): the dynamic pressure this part stands, across it or, opened out, from anywhere
      const ar = airRating(d);
      p._rq = ar ? ar.q : 0; p._rqOpen = !!(ar && ar.flow === 'open');
      if (p._ad === undefined) p._ad = 0;
      // an opened solar panel is a flat plate standing out from the hull, in the plane of the stack axis
      p._pA = d.solar && !d.solar.fixed && d.solar.span > 0 ? d.solar.span * d.h : 0;
      p._pArm = p._pA > 0 ? ((d.rw || 0) + d.solar.span) / 2 : 0;
      // tilted parts (pitch / roll set in the builder): own +Y axis `_a*`, wing normal `_n*` and span `_s*` in craft axes
      p._tilt = !!(p.pitch || p.roll);
      if (p._tilt) {
        partQuatTo(p, _pq);
        _a.set(0, 1, 0).applyQuaternion(_pq); p._ax = _a.x; p._ay = _a.y; p._az = _a.z;
        _a.set(0, 0, -1).applyQuaternion(_pq); p._nx = _a.x; p._ny = _a.y; p._nz = _a.z;
        _a.set(1, 0, 0).applyQuaternion(_pq); p._sx = _a.x; p._sy = _a.y; p._sz = _a.z;
      } else { p._ax = 0; p._ay = p.flip ? -1 : 1; p._az = 0; }
      // a side port (dock.side) is a radial part whose mating face looks straight out from the hull; free until docked
      p._side = !!(d.dock && d.dock.side);
      if (p._side) { p._face = p.dockedTo === null || p.dockedTo === undefined ? 1 : 0; if (p._face) this._ports.push(p); }
      if (p._stack) {
        let coverTop = 0, coverBot = 0, hasTop = false, hasBot = false;
        for (const id of p.links) {
          const n = parts.get(id);
          if (!n.def.attach.stack) continue;
          if (Math.abs(n.pos.x - p.pos.x) > 1e-3 || Math.abs(n.pos.z - p.pos.z) > 1e-3) continue;
          if (n.pos.y > p.pos.y) { coverTop = Math.max(coverTop, n._rB); hasTop = true; } else { coverBot = Math.max(coverBot, n._rT); hasBot = true; }
        }
        p._hasT = hasTop; p._hasB = hasBot;
        if (d.dock) {   // a port is usable when one of its faces is exposed
          p._face = !hasTop ? 1 : !hasBot ? -1 : 0;
          if (p._face) this._ports.push(p);
        }
        p._covT = coverTop; p._covB = coverBot;
        const rT = p._rT, rB = p._rB, rM = Math.max(rT, rB);
        const dragT = p.flip ? d.drag.bottom : d.drag.top, dragB = p.flip ? d.drag.top : d.drag.bottom;
        // (a separator ring on its own is hollow: the air meets its rim, not a disc)
        if (d.shape === 'decoupler' && !hasTop && !hasBot) { coverTop = TUNING.RING_BORE * rT; coverBot = TUNING.RING_BORE * rB; }
        let aUp = Math.PI * Math.max(0, rT * rT - coverTop * coverTop);
        let aDown = Math.PI * Math.max(0, rB * rB - coverBot * coverBot);
        // flat faces right the body when they lead; a cone flank does the opposite
        p._sUp = aUp * dragT; p._sDown = aDown * dragB;
        if (rB > rT) { const fl = Math.PI * (rB * rB - rT * rT); aUp += fl; p._sUp -= fl * dragT; }
        else if (rT > rB) { const fl = Math.PI * (rT * rT - rB * rB); aDown += fl; p._sDown -= fl * dragB; }
        p._aUp = aUp * dragT; p._aDown = aDown * dragB; p._aSide = (rT + rB) * d.h * d.drag.side;
        // above the speed of sound: how blunt each face is (which drag curve it follows), and the part's Newtonian
        // table. A heat shield or capsule base is a spherical cap (def.capPhi, degrees) when nothing covers it.
        p._bUp = bluntness(dragT); p._bDown = bluntness(dragB);
        const cap = (d.capPhi !== undefined ? d.capPhi : (d.heatshield || (d.shape === 'capsule' && d.rBottom > d.rTop)) ? TUNING.CAP_PHI : 0) * Math.PI / 180;
        p._nt = newtonTable(rB, rT, d.h, coverBot, coverTop, p.flip ? 0 : cap, p.flip ? cap : 0);
        p._rM = rM;
        const ref = 0.5 * Math.PI * rM * rM;
        p._eUp = Math.min(1, aUp / ref); p._eDown = Math.min(1, aDown / ref);
        // heating: the effective nose radius of each end (a cap's radius of curvature, a cone's tip, a flat face as
        // a nose of three face radii), the flank's own radius, and the heat capacity of the skin per area
        const capT = p.flip ? cap : 0, capB = p.flip ? 0 : cap;
        const tip = d.tipR !== undefined ? d.tipR : TUNING.HEAT_TIP_R;
        p._hRu = Math.max(TUNING.HEAT_EDGE_MIN, capT > 0 && !hasTop ? rT / Math.sin(capT) : Math.max(TUNING.HEAT_FLAT_R * rT, rT < rB ? tip * rB : 0));
        p._hRd = Math.max(TUNING.HEAT_EDGE_MIN, capB > 0 && !hasBot ? rB / Math.sin(capB) : Math.max(TUNING.HEAT_FLAT_R * rB, rB < rT ? tip * rT : 0));
        p._hRs = Math.max(TUNING.HEAT_EDGE_MIN, 0.5 * (rT + rB));
        p._hA = Math.PI * rM * rM;
        p._hc = skinCapacity(d, Math.PI * ((rT + rB) * Math.hypot(d.h, rT - rB) + rT * rT + rB * rB));
      } else {
        // heating of a radial part: a small body or an edge in the open stream
        const thick = d.rw > 0 ? d.rw : d.t > 0 ? d.t : 0.1;
        p._hRs = Math.max(TUNING.HEAT_EDGE_MIN, d.heatR !== undefined ? d.heatR : d.r > 0 ? d.r : 0.5 * thick);
        p._hA = d.r > 0 ? Math.PI * d.r * d.r : d.h * thick;
        p._hc = skinCapacity(d, d.r > 0 ? 2 * Math.PI * d.r * (d.h + d.r) : 2 * d.h * Math.max(d.t || 0.1, 0.1), d.r > 0 ? TUNING.HEAT_SKIN : 1);   // a small fitting is solid: all of it takes the heat
        // (a part that lies flat against the hull, the folding leg, states its own area: its box is long, what it shows the air is not)
        p._aRad = (d.wing || d.fin || d.flap) ? 0 : d.aRad !== undefined ? d.aRad : d.h * Math.max(d.t || 0.1, 0.1) * 0.8;
        // a solar array is a flat package against the hull: h tall, t wide, rw thick. It shows the air its big face
        // (h x t, the area above) only from the side it is mounted on; end on along the stack it shows t x rw, and
        // from along the hull's curve h x rw.
        if (d.shape === 'solar' && d.aRad === undefined && d.rw > 0 && d.t > 0) { p._aAx = d.t * d.rw * 0.8; p._aTan = d.h * d.rw * 0.8; }
        else p._aAx = -1;
        p._rM = 0.25 * d.h;
        if (d.fin) this._fins.push(p);
      }
    }
    // who can stand in whose wake: for each part, the stack parts wider than it (see _stepFlight, the shadow rule)
    for (const p of this._list) {
      let sh = null;
      for (const c of this._list) if (c !== p && c._stack && c._rM > p._rM * 1.02) (sh || (sh = [])).push(c);
      p._sh = sh; p._ex = 1;
    }
    this._wheel = wheel; this.cost = cost; this.crewCount = crewCount;
    this._driven = driven; this.commRange = commRange;
    // engines and the tanks of their section (parts reachable without crossing a decoupler part)
    for (const p of list) {
      if (!p.def.engine) continue;
      const tanks = [];
      // every propellant the engine can burn (a dual-cycle engine: one per mode); `prop` follows its mode
      const en = p.def.engine, props = [engineProp(p.def)];
      if (en.modes && !en.rings) for (let m = 1; m < en.modes.length; m++) props.push(engineProp(p.def, m));
      if (en.type !== 'solid') {
        const seen = new Set([p.id]), queue = [p];
        for (let i = 0; i < queue.length; i++) {
          const cur = queue[i];
          if (props.some(pr => feedsProp(cur.def.res, pr))) tanks.push(cur);
          for (const id of cur.links) {
            if (seen.has(id)) continue;
            const n = parts.get(id);
            if (n.def.decoupler) continue;
            seen.add(id); queue.push(n);
          }
        }
      }
      this._engines.push({ part: p, tanks, get prop() { return engineProp(p.def, p.mode); } });
    }
    if (!parts.has(this.controlId)) {
      const c = this._commands[0];
      this.controlId = c ? c.id : (list[0] ? list[0].id : null);
    }
    this._buildContacts();
    if (list.length > 1 && this.type !== 'eva') { if (this.structure) this.structure.build(); else this.structure = new Structure(this); }
    else this.structure = null;
  }

  /**
   * How much further (radians) the nose can come up before something aft of the main gear touches the ground,
   * rotating about the rearmost axle: the margin to a tail strike. On or just above the ground it uses the live clearances
   * (so a squashed suspension counts); otherwise the craft's geometry with the gear half compressed.
   * Infinity when nothing can strike or fewer than two wheels are down (`gearDown`: count retracted gear as down).
   */
  tailStrikeMargin(gearDown = false) {
    let y0 = Infinity, gz = 0, n = 0;
    let sag = 0;      // how much further the main gear can still squash (that lowers the tail too)
    for (const p of this._wheels) { if (!p.deployed && !gearDown) continue; n++; if (p._wy < y0) { y0 = p._wy; gz = p._wz + 0.5 * (p._travel || 0); sag = Math.max(0, (p._travel || 0) - Math.max(0, -(p._hp || 0))); } }
    if (n < 2) return Infinity;
    const live = this.grounded || this.radarAlt < 4;
    let best = Infinity;
    for (const c of this._pts) {
      if (c.kind !== 0 || c.p.def.wheel || !(c.y < y0 - 0.05)) continue;
      const a = Math.atan2(live && Number.isFinite(c.hp) ? c.hp - sag : c.z - gz, y0 - c.y);
      if (a < best) best = a;
    }
    return Math.max(0, best);
  }

  _buildContacts() {
    const cp = this._cp = [];
    const pts = this._pts = [];     // discrete contact samples for the ground / water dynamics
    const bp = this._bpts = [];     // buoyancy blobs: {p, x, y, z, rho (half-size), share}
    let minY = Infinity;
    for (const p of this._list) {
      const d = p.def, h2 = d.h / 2;
      p._nPts = 0;
      if (p._stack) {
        const levels = d.h < 0.5 ? [0] : [-d.h / 4, d.h / 4];
        const rho = Math.max(d.h / (2 * levels.length), 0.12);
        for (const ly of levels) {
          const r = 0.8 * (d.rBottom + (d.rTop - d.rBottom) * ((p.flip ? -ly : ly) / d.h + 0.5));
          for (let i = 0; i < 4; i++) bp.push({ p, x: p.pos.x + r * RING_COS[i * RING_N / 4], y: p.pos.y + ly, z: p.pos.z + r * RING_SIN[i * RING_N / 4], rho, share: 1 / (4 * levels.length) });
        }
        const rr = Math.max(d.rTop, d.rBottom);
        p._vol = Math.PI * d.h / 3 * (d.rTop * d.rTop + d.rTop * d.rBottom + d.rBottom * d.rBottom) || Math.PI * rr * rr * d.h;
      } else {
        bp.push({ p, x: p.pos.x, y: p.pos.y, z: p.pos.z, rho: Math.max(0.1, 0.35 * Math.max(d.h, d.rw || 0.2)), share: 1 });
        p._vol = (d.rw || 0.2) * (d.t || 0.2) * d.h * 0.5;
      }
      const add = (x, y, z, kind) => { pts.push({ p, x, y, z, kind, pen: false, f: 0 }); p._nPts++; };
      if (p._stack) {
        const rB = p._rB ?? d.rBottom, rT = p._rT ?? d.rTop;
        cp.push({ p, x: p.pos.x, y: p.pos.y - h2, z: p.pos.z, r: rB });
        cp.push({ p, x: p.pos.x, y: p.pos.y + h2, z: p.pos.z, r: rT });
        // A rover chassis is a flat tub, not a drum: its belly is 0.46 r under the axis (the skid plate a little lower),
        // its deck 0.3 r above, 1.78 r wide (render/parts/shapes_stack.js rover_body). With a full ring the hull
        // reached almost to the tyres' contact patch and the first crest it met threw the rover over.
        const tub = d.shape === 'rover_body';
        const ring = (y, r) => {
          if (r < 0.08) { add(p.pos.x, y, p.pos.z, 0); return; }
          if (tub) {
            const zb = -0.46 * r - 0.04, zt = 0.3 * r, w = 1.78 * r;
            for (const sx of [-1, 1]) { add(p.pos.x + sx * 0.3 * w, y, p.pos.z + zb, 0); add(p.pos.x + sx * 0.5 * w, y, p.pos.z + zt - 0.14 * r, 0); add(p.pos.x + sx * 0.43 * w, y, p.pos.z + zt, 0); }
            return;
          }
          for (let i = 0; i < RING_N; i++) add(p.pos.x + r * RING_COS[i], y, p.pos.z + r * RING_SIN[i], 0);
        };
        // a ring hidden inside an equal or wider neighbour is represented by that neighbour
        if (!((p._covB || 0) > rB + 1e-6)) ring(p.pos.y - h2, rB);
        if (!((p._covT || 0) >= rT - 1e-6)) ring(p.pos.y + h2, rT);
        else if ((p._covB || 0) > rB + 1e-6) add(p.pos.x, p.pos.y, p.pos.z, 0);
        // A separator is drawn with a collar and bolt heads 4 cm proud of the stack (render/parts/shapes_stack.js
        // decoupler), and both its rings are hidden in its neighbours: lying on its side it was the deepest thing in the ground.
        if (d.shape === 'decoupler' && !tub) {
          ring(p.pos.y, rB + 0.04);
          // Between two parts of the stack the blow of a fall is theirs, as it was when a ring was eight points and the
          // separator's seldom reached the ground first: it is the weakest part of any stack (9 m/s), and with sixteen
          // points every lander that fell over at home snapped in two at it.
          if (p._hasT && p._hasB) for (let i = pts.length - 1; i >= 0 && pts[i].p === p; i--) pts[i].skin = true;
        }
        // An interstage truss stands on this part and reaches the height of the engine it wrapped. While that engine
        // is still there its own mount ring (or the tank on it) is the contact; once the stack has split the open
        // rim of the lattice is the first thing to touch the ground.
        if (p.truss) for (const t of p.truss) {
          const dir = t.side * (p.flip ? -1 : 1);
          if (dir > 0 ? p._hasT : p._hasB) continue;
          const ty = p.pos.y + dir * (h2 + t.h);
          cp.push({ p, x: p.pos.x, y: ty, z: p.pos.z, r: t.r1 });
          ring(ty, t.r1);
        }
      } else if (d.wheel) {
        // tyre bottom with the suspension unloaded: wheels roll along craft +Y and stand on craft −Z
        const ext = Math.max(d.wheel.radius || 0.3, -p._oz * (d.rw || 0) / 2);
        p._wx = p.pos.x; p._wy = p.pos.y; p._wz = p.pos.z - ext;
        p._travel = Math.max(0.08, (d.wheel.travel || 0.6 * (d.wheel.radius || 0.3)));
        p._load = p._load || 0; p._steer = p._steer || 0; p._spin = p._spin || 0;
        if (p.deployed) {
          cp.push({ p, x: p._wx, y: p._wy, z: p._wz, r: 0 });
          add(p.pos.x, p.pos.y, p.pos.z - ext + Math.min(ext * 0.8, p._travel * 1.2), 2);   // hub / strut: crumples when the suspension bottoms out
        } else add(p.pos.x, p.pos.y, p.pos.z, 0);
      } else {
        // radial parts are a little shorter than their box; a whip antenna is drawn the whole length of it (a rover
        // stood on its tail on the pad had 6 cm of antenna in the slab)
        const r = (d.rw || 0.2) / 2, hr = h2 * (d.shape === 'antenna' ? 1 : 0.9);
        cp.push({ p, x: p.pos.x, y: p.pos.y - hr, z: p.pos.z, r });
        cp.push({ p, x: p.pos.x, y: p.pos.y + hr, z: p.pos.z, r });
        add(p.pos.x + p._ox * r, p.pos.y - hr, p.pos.z + p._oz * r, 0);
        add(p.pos.x + p._ox * r, p.pos.y + hr, p.pos.z + p._oz * r, 0);
        if (d.legs && !p.deployed && d.variant !== 'fold') {   // (a folding leg lies inside its box: the box's own points are all of it)
          // stowed, the pad hangs under the housing: its sole 3 cm (of the strut's scale) below the box, its rim out
          // to 0.24 from the part's middle (render/partmesh.js applyAnim, shapes_aero.js leg). A lander that stands
          // on its stowed legs (Moonstep on the pad) stood 9 cm into the slab.
          const ls = d.h / 1.2, sg = p.flip ? -1 : 1, sy = p.pos.y - (h2 + 0.03 * ls) * sg, fr = (d.variant === 'heavy' ? 0.26 : 0.2) * ls;
          cp.push({ p, x: p.pos.x + p._ox * 0.04 * ls, y: sy, z: p.pos.z + p._oz * 0.04 * ls, r: 0 });
          add(p.pos.x + p._ox * 0.04 * ls, sy, p.pos.z + p._oz * 0.04 * ls, 0);
          add(p.pos.x + p._ox * (0.04 * ls + fr), sy + 0.025 * ls * sg, p.pos.z + p._oz * (0.04 * ls + fr), 0);
        }
        if (d.legs && p.deployed) {
          const fx = p.pos.x + p._ox * d.legs.spread, fy = p.pos.y - d.legs.reach * (p.flip ? -1 : 1), fz = p.pos.z + p._oz * d.legs.spread;
          cp.push({ p, x: fx, y: fy, z: fz, r: 0 });
          // The foot and the rim of its pad belong to the leg's suspension (`leg`): _contact closes the strut by what
          // the deepest of them is under the ground, up to its stroke, and only then are they a hard contact.
          p._lp0 = pts.length; p._stroke = Math.max(0.02, d.legs.stroke || TUNING.LEG_STROKE * d.legs.reach); p._sg = p.flip ? -1 : 1;
          p._comp = p._comp || 0; p._pen = 0; p._x = p._x || 0;
          add(fx, fy, fz, 1);
          // The foot is a dished pad, not a point (render/parts/shapes_aero.js leg: radius 0.2 of the strut's scale,
          // 0.26 on the heavy one, its rim 2.5 cm above its sole). Without the rim a craft lying on its side had the
          // pads standing 20 cm into the ground, and on a slope the downhill edge of each pad was buried.
          const ls = d.legs.foot ? d.legs.foot / 0.2 : d.h / 1.2, fr = (d.variant === 'heavy' ? 0.26 : 0.2) * ls, ry = fy + 0.025 * ls * (p.flip ? -1 : 1);
          add(fx + p._ox * fr, ry, fz + p._oz * fr, 1); add(fx - p._ox * fr, ry, fz - p._oz * fr, 1);
          add(fx - p._oz * fr, ry, fz + p._ox * fr, 1); add(fx + p._oz * fr, ry, fz - p._ox * fr, 1);
          // (and the four points between: a square in a round pad leaves 29 % of its radius outside, 6 cm of the pad
          // of a craft lying on its legs)
          { const q = fr * Math.SQRT1_2, ax = p._ox, az = p._oz;
            add(fx + (ax - az) * q, ry, fz + (az + ax) * q, 1); add(fx + (ax + az) * q, ry, fz + (az - ax) * q, 1);
            add(fx - (ax - az) * q, ry, fz - (az + ax) * q, 1); add(fx - (ax + az) * q, ry, fz - (az - ax) * q, 1); }
          p._lpN = pts.length - p._lp0;
          for (let i = p._lp0; i < pts.length; i++) pts[i].leg = true;
        } else if (d.legs) { p._comp = 0; p._pen = 0; p._x = 0; }
      }
    }
    for (const c of cp) minY = Math.min(minY, c.y);
    this._minY = cp.length ? minY : 0;
    // footprint of a wheeled vehicle (three or more wheels down): how far its tyres stand from the middle of them
    { let n = 0, sx = 0, sy = 0, far = 0;
      for (const p of this._wheels) if (p.deployed) { n++; sx += p._wx; sy += p._wy; }
      if (n >= 3) { sx /= n; sy /= n; for (const p of this._wheels) if (p.deployed) far = Math.max(far, Math.hypot(p._wx - sx, p._wy - sy)); }
      const span = n >= 3 ? clamp(far, 0.5, 6) : 0;
      if (span !== this._wheelSpan) { this._wheelSpan = span; if (this._gnd) this._gnd.body = null; } }
    this._contactStats();
  }
  _contactStats() {
    let baseR = 0, bound = 0;
    const com = this.com;
    for (const c of this._cp) {
      if (c.y <= this._minY + 0.15) baseR = Math.max(baseR, Math.hypot(c.x - com.x, c.z - com.z) + c.r);
      bound = Math.max(bound, Math.hypot(c.x - com.x, c.y - com.y, c.z - com.z) + c.r);
    }
    this._baseR = baseR; this._bound = bound + 0.5;
    this._baseH = com.y - this._minY;
  }

  /**
   * Entry trim for the capsule `cap`: where the centre of mass must sit, sideways along the vessel's +x, for the
   * vessel to rest at TUNING.TRIM_ANGLE to the airflow with its wide end leading, the centre of mass being at height
   * `cy`. Worked from the Newtonian tables of the stack parts on the capsule's axis (Mach 4 and above), with the
   * shadow rule. Returns { e, ux, uy, lx, ly, angle }: the offset (m), the direction of motion in the vessel's own
   * axes at trim, and the unit direction of the lift there. Null when the air cannot hold it (no force).
   */
  _solveTrim(cap, cy) {
    const lead = cap._rB >= cap._rT ? -1 : 1;                    // which end of the capsule meets the air
    const a = lead < 0 ? Math.PI - TUNING.TRIM_ANGLE : TUNING.TRIM_ANGLE;
    const ux = Math.sin(a), uy = Math.cos(a);
    let Fx = 0, Fy = 0, M = 0;
    for (const p of this._list) {
      if (!p._stack || !p._nt || Math.abs(p.pos.x - cap.pos.x) > 1e-3 || Math.abs(p.pos.z - cap.pos.z) > 1e-3) continue;
      const keep = 1 - this._shadeAt(p, ux, uy, 0);
      newtonAt(p._nt, uy, _tw);
      const fy = _tw[0] * keep, fx = _tw[1] * keep;
      Fx += fx; Fy += fy; M += _tw[2] * keep - (p.pos.y - cy) * fx;
    }
    if (!(Math.abs(Fy) > 1e-9)) return null;
    // the same parts head on, for how much less drag the vessel shows at its trim angle
    let F0 = 0;
    for (const p of this._list) {
      if (!p._stack || !p._nt || Math.abs(p.pos.x - cap.pos.x) > 1e-3 || Math.abs(p.pos.z - cap.pos.z) > 1e-3) continue;
      F0 += newtonAt(p._nt, lead, _tw)[0] * (1 - this._shadeAt(p, 0, lead, 0));
    }
    const along = Fx * ux + Fy * uy;
    let lx = Fx - along * ux, ly = Fy - along * uy;
    const ll = Math.hypot(lx, ly);
    if (ll > 1e-12) { lx /= ll; ly /= ll; } else { lx = uy; ly = -ux; }
    return { e: cap.pos.x + M / Fy, ux, uy, lx, ly, angle: TUNING.TRIM_ANGLE, ld: ll / Math.abs(along), kd: Math.abs(F0) > 1e-9 ? Math.abs(along / F0) : 1 };
  }
  /** How far the part `p` stands in the wake of a wider stack part, 0 to SHADOW share lost, for motion along (ux, uy, uz) in vessel axes: the shadow rule of _stepFlight at full strength. */
  _shadeAt(p, ux, uy, uz) {
    let shade = 0;
    const sh = p._sh, rp = p._rM;
    if (sh) for (let j = 0; j < sh.length; j++) {
      const c = sh[j], dx = p.pos.x - c.pos.x, dy = p.pos.y - c.pos.y, dz = p.pos.z - c.pos.z;
      const along = -(dx * ux + dy * uy + dz * uz);
      if (along <= 0) continue;
      const far = along / (2 * c._rM);
      if (far >= SHADOW_FAR) continue;
      const perp = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
      let sIn = 1 + (c._rM - perp - rp) / (0.5 * rp);
      if (sIn <= 0) continue;
      if (sIn > 1) sIn = 1;
      if (far > SHADOW_NEAR) sIn *= (SHADOW_FAR - far) / (SHADOW_FAR - SHADOW_NEAR);
      if (sIn > shade) shade = sIn;
    }
    return shade * (1 - SHADOW_KEEP);
  }
  /** Capsules that can take Entry trim. */
  get trimParts() { return this._list.filter(p => hasEntryTrim(p.def)); }
  get entryTrimOn() { return !!this._trim; }
  /** Switch Entry trim on or off on every capsule that has it. Returns the new state, or null when there is none. */
  setEntryTrim(on) {
    const ps = this.trimParts;
    if (!ps.length) return null;
    for (const p of ps) p.trim = !!on;
    this._updateMass(true);
    return !!on;
  }
  toggleEntryTrim() { return this.setEntryTrim(!this.trimParts.some(p => p.trim)); }
  /** Unit velocity through the air (the body turning under it), or null when nearly still. */
  airDirection(out) {
    const wy = TAU / this.body.rotPeriod, pos = this.pos, vel = this.vel;
    out.set(vel.x - wy * pos.z, vel.y, vel.z + wy * pos.x);
    return out.lengthSq() > 0.01 ? out.normalize() : null;
  }
  /**
   * The attitude Bank hold steers to: the trim attitude (wide end first at the trim angle with Entry trim on, the
   * present end first at no angle without), turned about the velocity so that the lift points `bank` from straight
   * up. Null when there is no airflow direction to hold to.
   */
  /** The attitude that puts the belly (vessel −Z) to the air. With nothing else said the nose is `bellyAoa` from the
   *  direction of travel, lifted toward straight up as seen across the flow. Guidance may instead give `bellyLift`,
   *  an inertial vector whose part across the flow is the sideways force wanted as a fraction of the drag, and
   *  `bellyNose`, the way the nose should lie (default: along that lift). Null with no airflow. */
  bellyAttitude(out) {
    const u = this.airDirection(_c);
    if (!u) return null;
    _up.copy(this.pos).normalize();
    const h = _a.copy(_up).addScaledVector(u, -_up.dot(u));
    if (h.lengthSq() < 1e-6) { _e.set(0, 1, 0).applyQuaternion(this.q); h.copy(_e).addScaledVector(u, -_e.dot(u)); if (h.lengthSq() < 1e-8) return null; }
    h.normalize();
    const z = _d;
    if (this.bellyLift) {
      z.copy(this.bellyLift).addScaledVector(u, -this.bellyLift.dot(u));
      const m = z.length(); if (m > 1) z.multiplyScalar(1 / m);
      z.sub(u).normalize();
    } else z.copy(u).multiplyScalar(-Math.sin(this.bellyAoa)).addScaledVector(h, Math.cos(this.bellyAoa));
    // (a round hull makes its sideways force along its own length and nowhere else: the lift goes where the nose
    // leans, so with a lift asked for and no nose direction given, the nose is laid along the lift)
    const y = _b;
    if (this.bellyNose) y.copy(this.bellyNose);
    else if (this.bellyLift) { y.copy(this.bellyLift).addScaledVector(u, -this.bellyLift.dot(u)); if (y.lengthSq() < 1e-6) y.copy(h); }
    else y.copy(h);
    y.addScaledVector(z, -y.dot(z));
    if (y.lengthSq() < 1e-4) { y.set(0, 1, 0).applyQuaternion(this.q).addScaledVector(z, -y.dot(z)); if (y.lengthSq() < 1e-6) return null; }
    y.normalize();
    const x = _e.crossVectors(y, z);
    return out.setFromRotationMatrix(_m4.makeBasis(x, y, z));
  }
  bankAttitude(out) {
    const u = this.airDirection(_c);
    if (!u) return null;
    _up.copy(this.pos).normalize();
    const h = _a.copy(_up).addScaledVector(u, -_up.dot(u));        // straight up, seen across the flow
    if (h.lengthSq() < 1e-8) return null;
    h.normalize();
    const side = _b.crossVectors(u, h);                              // to the right of the path, looking along it
    const cb = Math.cos(this.bank), sb = Math.sin(this.bank);
    const L = _d.copy(h).multiplyScalar(cb).addScaledVector(side, sb);
    const tr = this._trim;
    let bux = 0, buy, blx = 1, bly = 0;
    if (tr) { bux = tr.ux; buy = tr.uy; blx = tr.lx; bly = tr.ly; }
    else buy = _e.set(0, 1, 0).applyQuaternion(this.q).dot(u) >= 0 ? 1 : -1;
    out.setFromUnitVectors(_e.set(bux, buy, 0), u);
    const l1 = _e.set(blx, bly, 0).applyQuaternion(out);
    const ang = Math.atan2(_a.crossVectors(l1, L).dot(u), l1.dot(L));
    return out.premultiply(_qt.setFromAxisAngle(u, ang));
  }
  /**
   * What the entry predictor (js/core/entry.js) needs to know about this vessel as it flies now: its mass, its drag
   * area against Mach number for the end that leads, and, with Entry trim on, the lift-to-drag ratio and the bank.
   * The bank is the commanded one under Bank hold, else the bank it has now.
   */
  entryModel() {
    const tr = this._trim, u = this.airDirection(_c);
    let tail = true;
    if (tr) tail = tr.uy < 0;
    else if (u) { const a = _e.set(0, 1, 0).applyQuaternion(this.q).dot(u); if (Math.abs(a) > 0.3) tail = a < 0; }
    let bank = 0;
    if (tr) { if (this.ctrl.sas && this.ctrl.sasMode === 'bankHold') bank = this.bank; else { const b = this.bankNow(); bank = b === null ? this.bank : b; } }
    // a heat shield that leads the way down loses ablator, and the prediction lets it
    let ablate = null;
    for (const p of this._list) {
      if (!p._stack || !p.def.heatshield || !(p.res.ablator > 0)) continue;
      const e = tail ? p._eDown : p._eUp;
      if (e > 0.5) ablate = { k: e / Math.sqrt(tail ? p._hRd : p._hRu), area: p._hA, left: p.res.ablator };
    }
    return { mass: this.mass, drag: this.axialDragTable(tail), dragScale: tr ? tr.kd : 1, ld: tr ? tr.ld : 0, ldMach: [0.7, 1.5], bank, ablate, heatFactor: this.axialHeatFactor(tail) };
  }
  /**
   * The air force of the last step split along and across the airflow: { drag, lift (N), ld, dir (unit lift direction in
   * the inertial frame, written to `outDir` when given) }. Null with no air force to speak of.
   */
  liftDrag(outDir = null) {
    const u = this.airDirection(_c);
    const F = _d.copy(this.aeroLocal).applyQuaternion(this.q);
    if (!u || F.lengthSq() < 1e-6) return null;
    const drag = -F.dot(u);
    F.addScaledVector(u, drag);
    const lift = F.length();
    if (!(drag > 0)) return null;
    if (outDir) { if (lift > 1e-9) outDir.copy(F).multiplyScalar(1 / lift); else outDir.set(0, 0, 0); }
    return { drag, lift, ld: lift / drag };
  }
  /** Bank now (rad): the angle of the body's lift direction from straight up, about the velocity. Null with no airflow. */
  bankNow() {
    const u = this.airDirection(_c);
    if (!u) return null;
    _up.copy(this.pos).normalize();
    const h = _a.copy(_up).addScaledVector(u, -_up.dot(u));
    if (h.lengthSq() < 1e-8) return null;
    h.normalize();
    // the lift the air is making now, when there is some; else the side the trim would lift to
    const tr = this._trim, ldv = this.liftDrag(_ul);
    const l = ldv && ldv.ld > 0.03 ? _e.copy(_ul) : _e.set(tr ? tr.lx : 1, tr ? tr.ly : 0, 0).applyQuaternion(this.q);
    l.addScaledVector(u, -l.dot(u));
    if (l.lengthSq() < 1e-8) return null;
    return Math.atan2(_b.crossVectors(h, l).dot(u), h.dot(l));
  }

  /** Recompute mass, centre of mass and inertia. With `shift`, `pos` follows the CoM so parts do not jump. */
  _updateMass(shift = true) {
    let m = 0, cx = 0, cy = 0, cz = 0;
    for (const p of this._list) {
      let pm = p.def.mass * 1000;
      const res = p.res, cy0 = cy;
      for (const k in res) if (k !== 'elec') pm += res[k];
      if (p.truss) for (const t of p.truss) {   // the lattice ring it carries: its mass sits half-way up the ring
        pm += t.mass;
        cy += t.mass * t.side * (p.flip ? -1 : 1) * (p.def.h + t.h) / 2;
      }
      p.mass = pm;
      m += pm; cx += pm * p.pos.x; cy += pm * p.pos.y; cz += pm * p.pos.z;
      const oy = p.def.comY;   // ballast low in a capsule: its mass sits off the part's centre along its own axis
      if (oy) { cx += pm * oy * (p._ax || 0); cy += pm * oy * (p._ay ?? (p.flip ? -1 : 1)); cz += pm * oy * (p._az || 0); }
      // where this part's mass sits (ballast and truss included): structure.js takes its loads about these points
      p._mx = p.pos.x + (oy ? oy * (p._ax || 0) : 0); p._mz = p.pos.z + (oy ? oy * (p._az || 0) : 0);
      p._my = pm > 0 ? (cy - cy0) / pm : p.pos.y;
    }
    if (!(m > 0)) { this.mass = 0; return; }
    cx /= m; cy /= m; cz /= m;
    // Entry trim (docs/ENTRY.md): ballast inside the capsule moves sideways, along the vessel's +x, far enough that
    // the Newtonian air force at the trim angle passes through the centre of mass.
    this._trim = null;
    for (const p of this._list) {
      if (!p.trim || !p._stack || !p._nt || !(p.mass > 0)) continue;
      const tr = this._solveTrim(p, cy);
      if (!tr) continue;
      const lim = TUNING.TRIM_MAX_SHIFT * Math.max(p._rT, p._rB);
      let dx = (tr.e - cx) * m / p.mass;
      if (dx > lim) dx = lim; else if (dx < -lim) dx = -lim;
      p._mx += dx; cx += dx * p.mass / m;
      tr.e = cx; this._trim = tr;
      break;
    }
    let ix = 0, iy = 0, iz = 0;
    for (const p of this._list) {
      const d = p.def, pm = p.mass;
      // about where the part's mass sits (_mx, _my, _mz: a capsule's ballast, a truss, the entry trim shift), the same
      // points the centre of mass is taken from (until 2026-11-25 the geometric centre: a lone Acorn pod +37 % pitch)
      const dx = p._mx - cx, dy = p._my - cy, dz = p._mz - cz;
      const r = p._stack ? Math.max(d.rTop, d.rBottom) : (d.rw || 0.2) / 2;
      const own = pm * (3 * r * r + d.h * d.h) / 12;
      ix += pm * (dy * dy + dz * dz) + own;
      iz += pm * (dy * dy + dx * dx) + own;
      iy += pm * (dx * dx + dz * dz) + pm * r * r / 2;
    }
    const com = this.com;
    if (shift && (cx !== com.x || cy !== com.y || cz !== com.z)) {
      _a.set(cx - com.x, cy - com.y, cz - com.z);
      if (!this.landed) {
        // velocity of the new CoM point, then move the reference point
        _b.crossVectors(this.w, _a).applyQuaternion(this.q);
        this.vel.add(_b);
        this.pos.add(_a.applyQuaternion(this.q));
      }
    }
    com.set(cx, cy, cz);
    this.mass = m;
    const floor = m * 0.02;
    this.inertia.set(Math.max(ix, floor), Math.max(iy, floor), Math.max(iz, floor));
    // control authority sums that depend on the CoM
    this._finAuth.set(0, 0, 0);
    // control surfaces: how much each one helps pitch / roll / yaw follows from where it sits relative to the CoM
    let Lx = 0.05, Ly = 0.05, Lz = 0.05;
    for (const p of this._wings) {
      if (!p._wCtl) continue;
      const nx = p._tilt ? p._nx : p._oz, ny = p._tilt ? p._ny : 0, nz = p._tilt ? p._nz : -p._ox;
      const rx = p.pos.x - cx, ry = p.pos.y - cy, rz = p.pos.z - cz;
      p._tx = ry * nz - rz * ny; p._ty = rz * nx - rx * nz; p._tz = rx * ny - ry * nx;     // torque per unit force along the wing normal
      const c = p._wCtl;
      if ((c === 'auto' || c === 'pitch') && Math.abs(p._tx) > Lx) Lx = Math.abs(p._tx);
      if ((c === 'auto' || c === 'roll') && Math.abs(p._ty) > Ly) Ly = Math.abs(p._ty);
      if ((c === 'auto' || c === 'yaw') && Math.abs(p._tz) > Lz) Lz = Math.abs(p._tz);
    }
    const ca = this._ctlAuth.set(0, 0, 0);
    for (const p of this._wings) {
      p._kp = p._kr = p._ky = 0;
      const c = p._wCtl;
      if (!c) continue;
      const gain = (t, L) => { const k = t / L; return Math.abs(k) < 0.25 ? 0 : k; };
      if (c === 'auto' || c === 'pitch') p._kp = c === 'pitch' ? Math.sign(p._tx) || 0 : gain(p._tx, Lx);
      if (c === 'auto' || c === 'roll') p._kr = c === 'roll' ? Math.sign(p._ty) || 0 : gain(p._ty, Ly);
      if (c === 'auto' || c === 'yaw') p._ky = c === 'yaw' ? Math.sign(p._tz) || 0 : gain(p._tz, Lz);
      const f = p._wArea * p._wSlope * p._wTau * TUNING.CTRL_DEFLECT;
      p._cax = f * Math.abs(p._tx * p._kp); p._cay = f * Math.abs(p._ty * p._kr); p._caz = f * Math.abs(p._tz * p._ky);
      ca.x += p._cax; ca.y += p._cay; ca.z += p._caz;
    }
    const ra = this._rcsAuth.set(0, 0, 0);
    let rt = 0;
    for (const p of this._rcs) {
      const T = p.def.rcs.thrust * 1000, dy = Math.abs(p.pos.y - cy), R = Math.hypot(p.pos.x - cx, p.pos.z - cz);
      ra.x += T * dy * TUNING.RCS_ARM; ra.z += T * dy * TUNING.RCS_ARM; ra.y += T * R * TUNING.RCS_ARM;
      rt += T; this._rcsIsp = p.def.rcs.isp;
    }
    this._rcsThrust = rt;
    this._contactStats();
    this._massDirty = false;
  }

  // ------------------------------------------------------------------ resources
  _total(k) { const l = this._res[k]; let t = 0; if (l) for (const p of l) t += p.res[k]; return t; }
  /** Draw `amount` of a pooled resource; returns what was actually drawn. */
  _drain(k, amount) {
    const l = this._res[k];
    if (!l || !(amount > 0)) return 0;
    let total = 0;
    for (const p of l) total += p.res[k];
    if (total <= 0) return 0;
    if (amount >= total) { for (const p of l) p.res[k] = 0; return total; }
    const f = 1 - amount / total;
    for (const p of l) p.res[k] *= f;
    return amount;
  }
  _fill(k, amount) {
    const l = this._res[k];
    if (!l) return;
    let free = 0;
    for (const p of l) free += p.def.res[k] - p.res[k];
    if (free <= 0) return;
    const f = Math.min(1, amount / free);
    for (const p of l) p.res[k] += (p.def.res[k] - p.res[k]) * f;
  }
  updateResources() {
    const out = this.resources;
    for (const k in out) { out[k].amount = 0; out[k].max = 0; }
    for (const p of this._list) {
      for (const k in p.res) {
        const r = out[k] || (out[k] = { amount: 0, max: 0 });
        r.amount += p.res[k]; r.max += p.def.res[k];
      }
    }
    return out;
  }

  /**
   * Pump `amount` of `resource` ('fuel' | 'mono' | 'elec' | ...) from one part of this vessel to another
   * (docked vessels are one vessel, so this is how a tanker refuels a station). Limited by what the source
   * holds and by the free room in the destination. Returns the amount actually moved.
   */
  transferResource(fromPartId, toPartId, resource, amount = Infinity) {
    const a = this.parts.get(fromPartId), b = this.parts.get(toPartId);
    if (!a || !b || a === b || !(amount > 0)) return 0;
    if (!(resource in a.res) || !(resource in b.res)) return 0;
    if (resource === 'solid' || resource === 'ablator' || resource === 'evafuel') return 0;
    if (resource === 'lox' || resource === 'ch4') return 0;      // the cold liquids go through a propellant line: startPump
    const moved = Math.max(0, Math.min(amount, a.res[resource], b.def.res[resource] - b.res[resource]));
    if (!(moved > 0)) return 0;
    a.res[resource] -= moved; b.res[resource] += moved;
    if (resource !== 'elec') this._updateMass(true);
    for (const e of this._engines) if (e.part.flameout && e.part.def.engine.type !== 'solid' && feedAvail(e.tanks, e.prop) > 0) e.part.flameout = false;
    this.updateResources();
    this.estimateDeltaV();
    return moved;
  }

  // ------------------------------------------------------------------ pumping propellant between docked ships
  /** The docked pairs of ports that carry a propellant line: [[port, port, kg/s], ...]. */
  get propellantLines() {
    const out = [];
    for (const p of this._list) {
      if (!p.def.pipe || p.dockedTo === null || p.dockedTo === undefined || p.id > p.dockedTo) continue;
      const o = this.parts.get(p.dockedTo);
      if (o && o.def.pipe) out.push([p, o, Math.min(p.def.pipe, o.def.pipe)]);
    }
    return out;
  }
  /** The part ids on the same side of a propellant line as `portId` (everything joined to it without crossing a dock). */
  lineSide(portId) {
    const cut = new Set();
    for (const p of this._list) if (p.dockedTo !== null && p.dockedTo !== undefined) cut.add(p.id);
    cut.delete(portId);
    return this._component(portId, cut);
  }
  /**
   * Start pumping `resources` (default oxygen and methane) across a propellant line, from the ship on `fromPortId`'s
   * side to the ship on the other. A liquid in free fall floats anywhere in its tank, so the pump only draws while
   * something pushes the stack along its axis hard enough to hold the liquid on the source tank's outlet (its aft
   * end): TUNING.SETTLE_ACCEL. With `settle` (the default) the pump fires the RCS along the stack to do that itself.
   * The flow is the line's kg/s in all, shared between the liquids so that they finish together.
   * opts: resources, amount (kg in all; default all that fits), settle. → { ok, why? }.
   */
  startPump(fromPortId, opts = {}) {
    const line = this.propellantLines.find(l => l[0].id === fromPortId || l[1].id === fromPortId);
    if (!line) return { ok: false, why: 'no propellant line is connected there' };
    const a = line[0].id === fromPortId ? line[0] : line[1], b = a === line[0] ? line[1] : line[0];
    const sa = this.lineSide(a.id), sb = this.lineSide(b.id);
    const resources = (opts.resources || ['lox', 'ch4']).filter(r => r !== 'solid' && r !== 'ablator' && r !== 'evafuel');
    const from = [], to = [], want = {};
    let total = 0, up = 0, n = 0;
    for (const r of resources) {
      let have = 0, room = 0;
      for (const p of this._list) {
        if (!p.def.res || !(r in p.def.res)) continue;
        if (sa.has(p.id) && p.res[r] > 0) { have += p.res[r]; if (!from.includes(p.id)) from.push(p.id); up += p.flip ? -1 : 1; n++; }
        else if (sb.has(p.id) && p.def.res[r] - p.res[r] > 0) { room += p.def.res[r] - p.res[r]; if (!to.includes(p.id)) to.push(p.id); }
      }
      want[r] = Math.min(have, room); total += want[r];
    }
    if (!(total > 1e-6)) return { ok: false, why: from.length ? 'the tanks on the other side are full' : 'there is nothing to pump on that side' };
    const amount = opts.amount > 0 ? Math.min(opts.amount, total) : total;
    for (const r of resources) want[r] *= amount / total;
    this.pump = { from, to, fromPort: a.id, toPort: b.id, want, total: amount, moved: 0, rate: line[2], sign: up < 0 ? -1 : 1,
      settle: opts.settle !== false, settled: false, wait: 0, state: 'settling' };
    return { ok: true };
  }
  /** Stop the pump. `why` is kept on `lastPump` for the read-outs. */
  stopPump(why = 'stopped') {
    if (!this.pump) return;
    this.lastPump = { moved: this.pump.moved, total: this.pump.total, why };
    this.pump = null;
  }
  /** The RCS command (−1…1 along the stack) a running pump asks for to hold the liquid on the outlet. */
  _pumpSettle() {
    const p = this.pump;
    if (!p || !p.settle || !(this._rcsThrust > 0)) return 0;
    if (p.sign * this.thrust > 0 && p.sign * this.axialAccel >= TUNING.SETTLE_ACCEL) return 0;      // the engines are doing it
    return p.sign * Math.min(1, 1.5 * TUNING.SETTLE_ACCEL * this.mass / this._rcsThrust);
  }
  _stepPump(dt, ev) {
    const p = this.pump;
    const end = why => { this.stopPump(why); if (ev) ev.push({ type: 'pump', vessel: this, ...this.lastPump }); };
    if (!this.parts.has(p.fromPort) || this.parts.get(p.fromPort).dockedTo !== p.toPort) return end('the line came apart');
    p.settled = p.sign * this.axialAccel >= TUNING.SETTLE_ACCEL;
    if (!p.settled) {
      p.state = 'settling'; p.wait += dt;
      if (p.wait > TUNING.SETTLE_PATIENCE) end('the tanks are not settled: nothing is pushing the liquid onto the outlet');
      return;
    }
    p.wait = 0; p.state = 'pumping';
    let moved = 0;
    for (const r in p.want) {
      let left = Math.min(p.rate * dt * p.want[r] / p.total, p.want[r] * (1 - p.moved / p.total) + 1e-9);
      for (const fid of p.from) {
        const a = this.parts.get(fid);
        if (!a || !(a.res[r] > 0)) continue;
        for (const tid of p.to) {
          const b = this.parts.get(tid);
          if (!b || !(r in b.res)) continue;
          const m = Math.max(0, Math.min(left, a.res[r], b.def.res[r] - b.res[r]));
          a.res[r] -= m; b.res[r] += m; left -= m; moved += m;
          if (!(left > 1e-12)) break;
        }
        if (!(left > 1e-12)) break;
      }
    }
    if (moved > 0) { p.moved += moved; this._massDirty = true; }
    if (p.moved >= p.total - 1e-6) return end('done');
    if (!(moved > 0)) return end('nothing more will go across');
  }

  // ------------------------------------------------------------------ docking
  /** World position of a docking port's mating face and its outward axis (unit, world). Returns `outPos`. */
  portWorld(port, outPos = new Vector3(), outAxis = null) {
    this.portLocal(port, outPos).sub(this.com).applyQuaternion(this.q).add(this.pos);
    if (outAxis) this.portAxisLocal(port, outAxis).applyQuaternion(this.q);
    return outPos;
  }
  /** A port's mating face in craft coordinates: the exposed end of a stack ring, or the outer face of a side port. */
  portLocal(port, out = new Vector3()) {
    if (port._side) { const h = (port.def.rw || 0) / 2; return out.set(port.pos.x + Math.cos(port.rot) * h, port.pos.y, port.pos.z - Math.sin(port.rot) * h); }
    return out.set(port.pos.x, port.pos.y + (port._face || 1) * port.def.h / 2, port.pos.z);
  }
  /** The way a port's face looks, in craft coordinates (unit): along the stack for a ring, straight out for a side port. */
  portAxisLocal(port, out = new Vector3()) {
    return port._side ? out.set(Math.cos(port.rot), 0, -Math.sin(port.rot)) : out.set(0, port._face || 1, 0);
  }
  /** Inertial velocity of a point fixed to the vessel at craft coordinates (x, y, z). */
  pointVelocity(x, y, z, out = new Vector3()) {
    _e.set(x, y, z).sub(this.com);
    return out.crossVectors(this.w, _e).applyQuaternion(this.q).add(this.vel);
  }
  /** Ids of the ports of every docked pair: [[idA, idB], ...]. */
  get dockedPairs() {
    const out = [];
    for (const p of this._list) if (p.def.dock && p.dockedTo !== null && p.dockedTo !== undefined && p.id < p.dockedTo) out.push([p.id, p.dockedTo]);
    return out;
  }

  /**
   * Merge `other` into this vessel, port to port (called by the World when two free ports capture).
   * The other vessel's parts are re-expressed in this vessel's craft coordinates (ids are shifted past this
   * vessel's highest id), linear and angular momentum are conserved, this vessel keeps its control part.
   * Returns {idMap: Map(oldId → newId), portId, otherPortId} or null.
   */
  absorb(other, myPort, otherPort) {
    if (!other || other === this || this.landed || other.landed) return null;
    if (!myPort || !otherPort || !myPort._face || !otherPort._face) return null;
    const sA = myPort._face, sB = otherPort._face;
    const mA = this.mass, mB = other.mass, M = mA + mB;
    // --- conserved quantities (relative to this vessel's SOI body)
    const cPos = new Vector3().copy(this.pos).multiplyScalar(mA / M).addScaledVector(other.pos, mB / M);
    const cVel = new Vector3().copy(this.vel).multiplyScalar(mA / M).addScaledVector(other.vel, mB / M);
    const L = new Vector3();
    const spin = (v) => _a.set(v.inertia.x * v.w.x, v.inertia.y * v.w.y, v.inertia.z * v.w.z).applyQuaternion(v.q);
    L.add(spin(this)); L.add(spin(other));
    L.addScaledVector(_a.copy(this.pos).sub(cPos).cross(_b.copy(this.vel).sub(cVel)), mA);
    L.addScaledVector(_a.copy(other.pos).sub(cPos).cross(_b.copy(other.vel).sub(cVel)), mB);
    // --- snapped relative attitude: yaw θ about the stack axis, plus a flip when the ports face the same way
    _qa.copy(this.q).invert().multiply(other.q);
    _a.set(1, 0, 0).applyQuaternion(_qa);
    let theta = Math.atan2(-_a.z, _a.x);
    let flip = sA * sB > 0;
    const side = !!(myPort._side && otherPort._side);
    if (!!myPort._side !== !!otherPort._side) return null;
    if (side) {
      // side by side: the stacks lie parallel, nose by nose or nose by tail, whichever they are nearer; the yaw is
      // the one that turns the other's port to look straight back into this one
      flip = _a.set(0, 1, 0).applyQuaternion(_qa).y < 0;
      theta = myPort.rot + Math.PI + (flip ? otherPort.rot : -otherPort.rot);
    }
    const ct = Math.cos(theta), st = Math.sin(theta);
    this.portLocal(myPort, _a); const fax = _a.x, fay = _a.y, faz = _a.z;
    other.portLocal(otherPort, _a); const fbx = _a.x, fby = _a.y, fbz = _a.z;
    let offset = 0;
    for (const id of this.parts.keys()) if (id > offset) offset = id;
    for (const st2 of this.stages) for (const id of st2) if (id > offset) offset = id;
    const idMap = new Map();
    for (const id of other.parts.keys()) idMap.set(id, id + offset);
    const myName = this.name, otherName = other.name, otherType = other.type;
    for (const p of other.parts.values()) {
      let x = p.pos.x - fbx, y = p.pos.y - fby, z = p.pos.z - fbz;
      if (flip) { y = -y; z = -z; }
      p.pos.set(fax + x * ct + z * st, fay + y, faz - x * st + z * ct);
      if (flip) { p.rot = theta - p.rot; p.flip = !p.flip; } else p.rot = theta + p.rot;
      p.id = idMap.get(p.id);
      p.links = p.links.filter(id => idMap.has(id)).map(id => idMap.get(id));
      if (p.dockedTo !== null && p.dockedTo !== undefined) p.dockedTo = idMap.get(p.dockedTo) ?? null;
      this.parts.set(p.id, p);
    }
    myPort.links.push(otherPort.id); otherPort.links.push(myPort.id);
    myPort.dockedTo = otherPort.id; otherPort.dockedTo = myPort.id;
    myPort.dockName = myName; myPort.dockType = this.type;
    otherPort.dockName = otherName; otherPort.dockType = otherType;
    myPort.dockReady = otherPort.dockReady = true;
    // staging: what the absorbed vessel had left to fire goes after this vessel's own stages
    for (let i = other.stageIndex; i < other.stages.length; i++) {
      const st3 = other.stages[i].filter(id => idMap.has(id)).map(id => idMap.get(id));
      if (st3.length) this.stages.push(st3);
    }
    for (const r of other.science) {
      if (!this.science.some(x => x.experiment === r.experiment && x.situation === r.situation && x.bodyId === r.bodyId)) this.science.push(r);
    }
    if (this.type === 'debris' && otherType === 'ship') this.type = 'ship';
    other.parts = new Map(); other._list = []; other._ports = [];
    other.stages = []; other.nodes = [];
    other.dead = true; other.absorbedInto = this;
    // --- new rigid body
    this._rebuild();
    this._updateMass(false);
    this.pos.copy(cPos); this.vel.copy(cVel);
    _qi.copy(this.q).invert();
    L.applyQuaternion(_qi);
    this.w.set(L.x / this.inertia.x, L.y / this.inertia.y, L.z / this.inertia.z);
    this.sasTarget = null;
    this._stamp++;
    this.updateResources();
    this.estimateDeltaV();
    for (const g in other.actionGroups) {
      const add = other.actionGroups[g].filter(a => idMap.has(a.part)).map(a => ({ part: idMap.get(a.part), action: a.action }));
      if (add.length) this.actionGroups[g] = (this.actionGroups[g] || []).concat(add);
    }
    return { idMap, portId: myPort.id, otherPortId: otherPort.id };
  }

  /**
   * Release the docked port `partId`: the side without the control part becomes a new Vessel (returned; the
   * World gives it an id). Both get a small push apart. Returns null if that port is not docked.
   */
  undockPort(partId, pushSpeed = 0.3) {
    const a = this.parts.get(partId);
    if (!a || a.dockedTo === null || a.dockedTo === undefined) return null;
    const b = this.parts.get(a.dockedTo);
    if (!b) { a.dockedTo = null; return null; }
    a.links = a.links.filter(id => id !== b.id);
    b.links = b.links.filter(id => id !== a.id);
    a.dockedTo = null; b.dockedTo = null;
    a.dockReady = false; b.dockReady = false;   // re-armed once the ports have drifted apart
    const keep = this._component(this.controlId, null);
    const near = keep.has(a.id) ? a : b, far = near === a ? b : a;
    if (keep.has(far.id)) { this._rebuild(); return null; }   // still joined some other way
    const ids = this._component(far.id, null);
    const axis = new Vector3().copy(far.pos).sub(near.pos);
    if (axis.lengthSq() < 1e-9) axis.set(0, 1, 0);
    axis.normalize().applyQuaternion(this.q);
    const other = this._splitOff(ids);
    if (far.dockName) other.name = far.dockName;
    if (far.dockType && other.type !== 'debris') other.type = far.dockType;
    const M = this.mass + other.mass;
    if (M > 0) {
      this.vel.addScaledVector(axis, -pushSpeed * other.mass / M);
      other.vel.addScaledVector(axis, pushSpeed * this.mass / M);
    }
    other._normalizeFrame();
    other.ctrl.sas = true; other.ctrl.sasMode = 'hold';
    this.sasTarget = null;
    this._stamp++;
    this.estimateDeltaV(); other.estimateDeltaV();
    return other;
  }

  /** If the control part is upside down in craft coordinates (after undocking a flipped module), turn the
   *  craft frame over so that local +Y is the control part's nose again. The world state does not change. */
  _normalizeFrame() {
    const c = this.controlPart;
    if (!c || !c.flip) return false;
    for (const p of this.parts.values()) { p.pos.set(p.pos.x, -p.pos.y, -p.pos.z); p.rot = -p.rot; p.flip = !p.flip; }
    this.com.set(this.com.x, -this.com.y, -this.com.z);
    this.q.multiply(_qa.set(1, 0, 0, 0)).normalize();
    this.w.set(this.w.x, -this.w.y, -this.w.z);
    this.sasTarget = null;
    this._rebuild();
    this._updateMass(false);
    return true;
  }

  // ------------------------------------------------------------------ staging and splitting
  /** Part ids that would be dropped if the decouplers in `ids` fired now. */
  dropSet(ids) {
    const cut = new Set();
    for (const id of ids) { const p = this.parts.get(id); if (p && p.def.decoupler) cut.add(id); }
    const drop = new Set();
    if (!cut.size) return drop;
    const keep = this._component(this.controlId, cut);
    for (const p of this._list) if (!keep.has(p.id)) drop.add(p.id);
    return drop;
  }
  _component(startId, blocked) {
    const seen = new Set();
    if (!this.parts.has(startId) || (blocked && blocked.has(startId))) return seen;
    seen.add(startId);
    const queue = [startId];
    for (let i = 0; i < queue.length; i++) {
      for (const id of this.parts.get(queue[i]).links) {
        if (seen.has(id) || (blocked && blocked.has(id)) || !this.parts.has(id)) continue;
        seen.add(id); queue.push(id);
      }
    }
    return seen;
  }
  /** True if some stage at or after stageIndex still holds an engine. */
  hasEngineStagesLeft() {
    for (let i = this.stageIndex; i < this.stages.length; i++) {
      for (const id of this.stages[i]) { const p = this.parts.get(id); if (p && p.def.engine) return true; }
    }
    return false;
  }

  /** Fire the next stage. Returns the list of events ({type, ...}); debris vessels arrive in 'decouple' events. */
  activateNextStage(events = []) {
    if (this.stageIndex >= this.stages.length) return events;
    const si = this.stageIndex++;
    const ids = this.stages[si].slice();
    events.push({ type: 'stage', vessel: this, stage: si });
    for (const id of ids) {
      const p = this.parts.get(id);
      if (!p || !p.def.decoupler) continue;
      // hot staging: the engines in this stage light now, and the ring lets go a moment later (see simulate)
      if (p.def.decoupler.hot && !this.landed && ids.some(x => { const e = this.parts.get(x); return e && e.def.engine; })) {
        this.hotDue = { id: p.id, t: TUNING.HOT_STAGE_DELAY };
        events.push({ type: 'hotstage', vessel: this, part: p });
      } else this._decouple(p, events);
    }
    for (const id of ids) {
      const p = this.parts.get(id);
      if (!p) continue;
      if (p.def.engine && !p.ignited) { p.ignited = true; }
      else if (p.def.chute && p.deployed === 'stowed') {
        p.deployed = 'armed';
        events.push({ type: 'chute', vessel: this, part: p, state: 'armed' });
      }
    }
    this.estimateDeltaV();
    return events;
  }

  _decouple(dec, events) {
    const keep = this._component(this.controlId, new Set([dec.id]));
    if (!keep.size) return;
    // the decoupler lets go of the controlling side and stays with the rest
    for (const id of dec.links.slice()) {
      if (!keep.has(id)) continue;
      const n = this.parts.get(id);
      n.links = n.links.filter(x => x !== dec.id);
      dec.links = dec.links.filter(x => x !== id);
    }
    const ids = this._component(dec.id, null);
    const keepCom = this._comOf(keep), dropCom = this._comOf(ids);
    const debris = this._splitOff(ids);
    // separation impulse
    const J = dec.def.decoupler.force * TUNING.DECOUPLE_IMPULSE;
    if (dec.def.attach.outer) _a.set(dec._ox, 0, dec._oz);
    else _a.set(0, dropCom.y >= keepCom.y ? 1 : -1, 0);
    _a.applyQuaternion(this.q);
    if (debris.mass > 0) debris.vel.addScaledVector(_a, J / debris.mass);
    if (this.mass > 0 && !this.landed) this.vel.addScaledVector(_a, -J / this.mass);
    const k = 0.12 / Math.max(1, Math.sqrt(debris.inertia.x / 2000));
    debris.w.x += hash3(dec.id, this.stageIndex, 1) * k;
    debris.w.z += hash3(dec.id, this.stageIndex, 2) * k;
    events.push({ type: 'decouple', vessel: this, debris, part: dec });
    // a stack separator fires at both ends: its second plane lets the ring go a moment later (see _shedRing)
    // (not for a stack standing on the ground: nothing has pulled the stages apart there, the ring is still round the
    // upper engine, and letting it go struck the bell and cost the vessel and its crew. It stays on the dropped stage.)
    if (dec.def.shape === 'decoupler' && debris.parts.size > 1 && !this.landed) debris.ringDue = { id: dec.id, t: TUNING.RING_DELAY };
  }
  /** The second plane of a stack separator. The ring stays on the stage it was dropped with for RING_DELAY seconds, long
   *  enough for the engine above to pull clear of the lattice round its bell, and is then thrown off sideways at RING_KICK m/s
   *  (and RING_LIFT m/s off the stage's end) as a third piece, with anything mounted on it. Sideways, because in thick air a
   *  light ring let go straight ahead of a stage is blown back onto it at once. The stage takes the equal and opposite push. */
  _shedRing(events) {
    const due = this.ringDue, ring = due && this.parts.get(due.id);
    this.ringDue = null;
    if (!ring || this.dead) return;
    // its stack neighbours sit on its axis; something mounted on its side does not, and goes with it
    const rest = ring.links.filter(id => { const n = this.parts.get(id); return n && Math.hypot(n.pos.x - ring.pos.x, n.pos.z - ring.pos.z) < 1e-3; });
    if (!rest.length) return;
    const up = this.parts.get(rest[0]).pos.y < ring.pos.y ? 1 : -1;      // which end of this stage the ring is on
    for (const id of rest) {
      const n = this.parts.get(id);
      n.links = n.links.filter(x => x !== ring.id);
      ring.links = ring.links.filter(x => x !== id);
    }
    const ids = this._component(ring.id, null);
    if (ids.size >= this.parts.size) return;
    const landed = this.landed, piece = this._splitOff(ids);
    const a = hash3(ring.id, this.stageIndex, 3) * Math.PI;
    const dv = new Vector3(Math.cos(a) * TUNING.RING_KICK, up * TUNING.RING_LIFT, Math.sin(a) * TUNING.RING_KICK).applyQuaternion(this.q);
    const mp = piece.mass, ms = this.mass, k = landed || !(mp > 0 && ms > 0) ? 0 : mp / (mp + ms);
    piece.vel.addScaledVector(dv, 1 - k);
    if (!landed) this.vel.addScaledVector(dv, -k);
    piece.w.x += hash3(ring.id, this.stageIndex, 4) * 0.6;
    piece.w.z += hash3(ring.id, this.stageIndex, 5) * 0.6;
    piece.name = this.name.replace(/ (booster|probe|debris)$/, '') + ' interstage';
    events.push({ type: 'decouple', vessel: this, debris: piece, part: ring });
  }
  _comOf(ids) {
    let m = 0; const c = new Vector3();
    for (const id of ids) { const p = this.parts.get(id); m += p.mass; c.addScaledVector(p.pos, p.mass); }
    return m > 0 ? c.multiplyScalar(1 / m) : c;
  }

  /** Move the given parts into a new vessel that inherits this vessel's motion. */
  _splitOff(ids) {
    const d = new Vessel();
    d.body = this.body;
    d.launched = true; d.launchUt = this.launchUt;
    d.sunlit = this.sunlit;
    let hasCmd = false;
    for (const id of ids) {
      const p = this.parts.get(id);
      this.parts.delete(id);
      d.parts.set(id, p);
      if (p.def.command && (p.def.command !== 'crew' || p.crew.length)) hasCmd = true;
    }
    d.type = hasCmd ? 'ship' : 'debris';
    // a dropped stage that can still be flown and has engines of its own is a booster; without engines, a probe
    let hasEngine = false;
    if (hasCmd) for (const p of d.parts.values()) if (p.def.engine) { hasEngine = true; break; }
    d.name = this.name + (hasCmd ? (hasEngine ? ' booster' : ' probe') : ' debris');
    d.stages = this.stages.map(s => s.filter(id => d.parts.has(id)));
    for (const g in this.actionGroups) {
      const mine = this.actionGroups[g].filter(x => d.parts.has(x.part));
      if (mine.length) d.actionGroups[g] = mine.map(x => ({ ...x }));
    }
    d.stageIndex = Math.min(this.stageIndex, d.stages.length);
    d._filterStages();
    d.controlId = null;
    d._rebuild();
    d._updateMass(false);
    const oldCom = _e.copy(this.com);
    // world state of the debris CoM
    _b.copy(d.com).sub(oldCom);
    d.q.copy(this.q); d.w.copy(this.w);
    if (this.landed) this.syncLanded(this._lastUt || 0);
    d.pos.copy(_b).applyQuaternion(this.q).add(this.pos);
    d.vel.crossVectors(this.w, _b).applyQuaternion(this.q).add(this.vel);
    d.situation = this.landed ? 'flying' : this.situation;
    if (!hasCmd) d.ctrl.throttle = 0;
    d.updateResources();
    // what is left
    const com0 = this.com.clone();
    this._filterStages();
    this._rebuild();
    this._updateMass(true);
    this._repin(com0, false);
    // A ship that was docked and is set free by breakage (its port or the part behind it destroyed) and not by
    // undocking: give it back its own name and its own frame, as undockPort does. Docked nose to nose its parts are
    // stored end for end, and without this its "prograde" pointed the real nose backwards and a burn slowed it down.
    if (hasCmd) {
      let was = null;
      for (const p of d.parts.values()) {
        if (p.dockedTo === null || p.dockedTo === undefined || d.parts.has(p.dockedTo)) continue;
        if (p.dockName) was = p;
        p.dockedTo = null; p.dockReady = false;
      }
      if (was) { d.name = was.dockName; if (was.dockType) d.type = was.dockType; }
      d._normalizeFrame();
    }
    return d;
  }
  /**
   * A resting vessel is held by its centre of mass. When parts leave it (a stage dropped, a payload released, a part
   * destroyed) the centre of mass moves in the craft, and holding the new one at the old point moved every part that
   * was left: a lander sank 2.6 m into its own descent stage, a carrier hung 3.9 m in the air. Here the hold follows
   * the centre of mass, so the parts stay where they stood.
   * `com0` = the centre of mass (craft frame) before the change.
   */
  _repin(com0, wake) {
    const s = this.surface;
    if (!this.landed || !s || this.type === 'eva') return;
    const body = this.body;
    const d = new Vector3().copy(this.com).sub(com0).applyQuaternion(s.qRel);
    const p = new Vector3().copy(s.dir).multiplyScalar(body.radius + s.h).add(d);
    const R = p.length();
    if (!(R > 0)) return;
    s.dir.copy(p).multiplyScalar(1 / R); s.h = R - body.radius;
    s.fixed = true; s.gh = undefined;          // a pad or runway stand becomes an ordinary rest: it no longer sits on its lowest point
    // Parts that broke off wake it to settle on what is left. A stage or payload let go on purpose does not: the
    // vessel may be standing on the piece it dropped, and vessels do not rest on one another in this model, so
    // woken it fell through its own descent stage to the ground.
    if (wake) this._wake = true;
    this.syncLanded(this._lastUt || 0);
  }
  _filterStages() {
    const out = [];
    let idx = 0;
    for (let i = 0; i < this.stages.length; i++) {
      const f = this.stages[i].filter(id => this.parts.has(id));
      if (i < this.stageIndex) { out.push(f); idx++; } else if (f.length) out.push(f);
    }
    this.stages = out; this.stageIndex = idx;
  }

  /** Destroy parts (explosions); the vessel may split or die. */
  destroyParts(ids, events, reason = 'crash') {
    let any = false;
    for (const id of ids) {
      const p = this.parts.get(id);
      if (!p) continue;
      any = true;
      p.destroyed = true;
      events.push({ type: 'explosion', pos: this.partWorldPos(p), body: this.body, size: Math.max(p.def.h, 2 * (p.def.r || p.def.rw || 0.3)), partName: p.def.name, vessel: this });
      for (const name of p.crew) events.push({ type: 'crewLost', name, vessel: this });
      p.crew = [];
      this.parts.delete(id);
    }
    if (!any) return;
    if (!this.parts.size) {
      this.dead = true; this._list = [];
      events.push({ type: 'destroyed', vessel: this, reason });
      return;
    }
    for (const p of this.parts.values()) p.links = p.links.filter(id => this.parts.has(id));
    const hadControl = this.parts.has(this.controlId);
    // connected pieces
    const pieces = [];
    const seen = new Set();
    for (const p of this.parts.values()) {
      if (seen.has(p.id)) continue;
      const comp = this._component(p.id, null);
      for (const id of comp) seen.add(id);
      pieces.push(comp);
    }
    let main = pieces.find(c => c.has(this.controlId));
    if (!main) main = pieces.find(c => [...c].some(id => this.parts.get(id).def.command));
    if (!main) {
      let best = -1;
      for (const c of pieces) { let m = 0; for (const id of c) m += this.parts.get(id).mass; if (m > best) { best = m; main = c; } }
    }
    this._list = [...this.parts.values()];
    for (const c of pieces) {
      if (c === main) continue;
      const debris = this._splitOff(c);
      events.push({ type: 'decouple', vessel: this, debris, part: null });
    }
    this._filterStages();
    const com0 = this.com.clone();
    this._rebuild();
    this._updateMass(true);
    this._repin(com0, true);
    if (!hadControl) {
      const cmd = this._commands[0];
      if (!cmd || (this.type !== 'debris' && !this._commands.some(c => c.def.command !== 'crew' || c.crew.length))) {
        if (this.type !== 'debris') { this.type = 'debris'; events.push({ type: 'destroyed', vessel: this, reason }); }
      }
    }
    this.estimateDeltaV();
  }

  /**
   * Air ratings of this vessel's parts as of the last flight step (docs/AERO_BREAKUP.md):
   * [{ part, name, q (Pa: the airflow the rating is judged on), rated (Pa), open (true: all of the flow, while deployed),
   *    util (q / rated), damage (0…1, torn off at 1) }]. Parts without a rating are left out.
   */
  airLoads() {
    const out = [];
    for (const p of this._list) if (p._rq > 0) out.push({ part: p.id, name: p.def.name, q: p._aq || 0, rated: p._rq, open: p._rqOpen, util: (p._aq || 0) / p._rq, damage: p._ad || 0 });
    return out;
  }

  /** Joints that gave way this step (structure.js): cut their links; whatever is no longer attached leaves. */
  _breakJoints(events) {
    const st = this.structure, broken = st.pending;
    st.pending = null;
    if (!broken || this.dead) return;
    const info = [];
    for (const j of broken) {
      const a = this.parts.get(j.a.id), b = this.parts.get(j.b.id);
      if (!a || !b || !a.links.includes(b.id)) continue;
      a.links = a.links.filter(x => x !== b.id);
      b.links = b.links.filter(x => x !== a.id);
      if (a.dockedTo === b.id) a.dockedTo = null;
      if (b.dockedTo === a.id) b.dockedTo = null;
      _a.set(j.px, j.py, j.pz).sub(this.com).applyQuaternion(this.q).add(this.pos);
      info.push({ a: a.id, b: b.id, kind: j.kind, mode: j.mode, util: j.util, aName: a.def.name, bName: b.def.name, pos: _a.clone(), air: j.air || null,
        loads: { r: j.r, capT: j.capT, capC: j.capC, capS: j.capS, rh: j.rh, rt: j.rt, axial: j.axial, shear: j.shear, bending: j.bending, torsion: j.torsion, relB: j.relB, relF: j.relF, mode: j.mode } });
    }
    if (!info.length) return;
    const pieces = [], seen = new Set();
    for (const p of this.parts.values()) {
      if (seen.has(p.id)) continue;
      const comp = this._component(p.id, null);
      for (const id of comp) seen.add(id);
      pieces.push(comp);
    }
    let main = pieces.find(c => c.has(this.controlId));
    if (!main) main = pieces.find(c => [...c].some(id => this.parts.get(id).def.command)) || pieces[0];
    const left = [];
    for (const c of pieces) {
      if (c === main) continue;
      const debris = this._splitOff(c);
      left.push(debris);
      events.push({ type: 'decouple', vessel: this, debris, part: null });
    }
    if (!left.length) { this._rebuild(); this._updateMass(true); }      // still held some other way (a docked ring)
    // A piece that breaks away is pushed clear and set turning: a little for a light one, next to nothing for half
    // a rocket. The push is shared with what it left, so momentum is kept.
    for (const d of left) {
      const md = d.mass, mm = this.mass;
      if (!(md > 0) || !(mm > 0) || this.landed) continue;
      _a.copy(d.pos).sub(this.pos);
      const sep = _a.length();
      if (sep < 1e-6) continue;
      _a.multiplyScalar(1 / sep);
      const dv = Math.min(STRUCT.DEBRIS_PUSH, STRUCT.DEBRIS_PUSH_MAX / md);
      d.vel.addScaledVector(_a, dv * mm / (md + mm));
      this.vel.addScaledVector(_a, -dv * md / (md + mm));
      const seed = (d._list[0] && d._list[0].id) | 0, k = STRUCT.DEBRIS_SPIN / Math.max(1, Math.sqrt(Math.max(d.inertia.x, d.inertia.z) / 40));
      d.w.x += hash3(seed, 7, 1) * k; d.w.y += hash3(seed, 7, 2) * k * 0.5; d.w.z += hash3(seed, 7, 3) * k;
    }
    for (const i of info) {
      const debris = left.find(d => d.parts.has(i.a) || d.parts.has(i.b)) || null;
      events.push({ type: 'structure', vessel: this, debris, joint: { a: i.a, b: i.b, kind: i.kind, aName: i.aName, bName: i.bName }, mode: i.mode, util: i.util, loads: i.loads, air: i.air, pos: i.pos, body: this.body });
    }
    this.estimateDeltaV();
  }

  // ------------------------------------------------------------------ toggles
  setLegs(down) {
    for (const p of this._legs) { p.deployed = !!down; }
    this._buildContacts();
    if (this.landed && this.surface && this.surface.fixed && this._legs.length) this._wake = true;
    return !!down;
  }
  /** Retractable landing gear (wheels with `wheel.retract`). Fixed wheels always stay down. */
  setGear(down) {
    let any = false;
    for (const p of this._wheels) if (p.def.wheel.retract) { p.deployed = !!down; any = true; }
    if (any) { this._buildContacts(); if (this.landed && this.surface && this.surface.fixed) this._wake = true; }
    return any ? !!down : true;
  }
  get gearDown() { let n = 0, d = 0; for (const p of this._wheels) if (p.def.wheel.retract) { n++; if (p.deployed) d++; } return n === 0 || d === n; }
  get hasGear() { return this._wheels.some(p => p.def.wheel.retract); }
  toggleGear() { return this.setGear(!this.gearDown); }
  setLights(on) { for (const p of this._lights) p.deployed = !!on; this.ctrl.lights = !!on; return !!on; }
  get lightsOn() { return this._lights.length > 0 && this._lights.every(p => p.deployed); }
  toggleLights() { return this.setLights(!this.lightsOn); }
  setAirbrakes(out) { for (const p of this._brakes) p.deployed = !!out; return !!out; }
  get airbrakesOut() { return this._brakes.length > 0 && this._brakes.every(p => p.deployed); }
  /** Wheel brakes and air brakes together (the B key). */
  setBrakes(on) { this.ctrl.brake = !!on; this.setAirbrakes(on); return !!on; }
  toggleBrakes() { return this.setBrakes(!this.ctrl.brake); }
  get legsDown() { return this._legs.length > 0 && this._legs.every(p => p.deployed); }
  toggleLegs() { return this.setLegs(!this.legsDown); }
  setSolar(out) { for (const p of this._solar) p.deployed = !!out; return !!out; }
  get solarOut() { return this._solar.length > 0 && this._solar.every(p => p.deployed); }
  toggleSolar() { return this.setSolar(!this.solarOut); }
  // ------------------------------------------------------------------ action groups
  /**
   * Do one part action (see partActions). `ev` collects events. → true if something happened.
   * 'runExperiment' and 'undock' need the World: they are reported as {type: 'action', …} events for it to carry out.
   */
  doAction(partId, action, ev = []) {
    const p = this.parts.get(partId);
    if (!p || this.dead) return false;
    const d = p.def;
    switch (action) {
      case 'toggleEngine': case 'toggle': case 'activateEngine': case 'shutdownEngine':
        if (action === 'toggle' && !d.engine) {
          const first = partActions(d)[0];
          return first && first.id !== 'toggleEngine' ? this.doAction(partId, first.id, ev) : false;
        }
        if (!d.engine) return false;
        if (d.engine.type === 'solid' && p.ignited) return false;                 // a lit booster stays lit
        p.ignited = action === 'activateEngine' ? true : action === 'shutdownEngine' ? false : !p.ignited;
        if (p.ignited && p.flameout && d.engine.type !== 'solid') p.flameout = false;
        this.estimateDeltaV();
        return true;
      case 'engineMode':
        if (!d.engine || !d.engine.modes) return false;
        return this.setEngineMode(partId, ((p.mode || 0) + 1) % d.engine.modes.length, ev);
      case 'deployChute':
        if (!d.chute || p.deployed !== 'stowed') return false;
        p.deployed = 'armed'; ev.push({ type: 'chute', vessel: this, part: p, state: 'armed' });
        return true;
      case 'cutChute':
        if (!d.chute || p.deployed === 'stowed' || p.deployed === 'cut') return false;
        p.deployed = 'cut'; p.deployT = 0; ev.push({ type: 'chute', vessel: this, part: p, state: 'cut' });
        return true;
      case 'decouple':
        if (!d.decoupler) return false;
        this._decouple(p, ev); this.estimateDeltaV();
        return true;
      case 'toggleLegs':
        if (!d.legs) return false;
        p.deployed = !p.deployed; this._buildContacts();
        if (this.landed && this.surface && this.surface.fixed) this._wake = true;
        return true;
      case 'toggleGear':
        if (!d.wheel || !d.wheel.retract) return false;
        p.deployed = !p.deployed; this._buildContacts();
        if (this.landed && this.surface && this.surface.fixed) this._wake = true;
        return true;
      case 'toggleSolar': if (!d.solar || d.solar.fixed) return false; p.deployed = !p.deployed; return true;
      case 'toggleLight': if (!d.light) return false; p.deployed = !p.deployed; return true;
      case 'entryTrim': if (!hasEntryTrim(d)) return false; p.trim = !p.trim; this._updateMass(true); return true;
      case 'toggleAirbrake': if (!d.airbrake) return false; p.deployed = !p.deployed; return true;
      case 'runExperiment': if (!d.experiment) return false; ev.push({ type: 'action', vessel: this, part: p, action }); return true;
      case 'undock':
        if (!d.dock || p.dockedTo === null || p.dockedTo === undefined) return false;
        ev.push({ type: 'action', vessel: this, part: p, action });
        return true;
      default: return false;
    }
  }
  /**
   * Fire an action group: '1'..'9', 'gear', 'lights', 'brakes' or 'abort' (case-insensitive; numbers accepted).
   * A group with saved actions runs exactly those. The four named groups have a built-in meaning when nothing is
   * saved for them: gear = toggle legs and retractable wheels, lights = toggle all lamps, brakes = toggle wheel
   * brakes and air brakes, abort = throttle to zero and shut down every liquid engine.
   * → number of actions carried out. Pushes {type: 'actionGroup', vessel, group, count} to `ev`.
   */
  fireGroup(name, ev = []) {
    const g = String(name).toLowerCase();
    if (this.dead || !ACTION_GROUPS.includes(g)) return 0;
    const list = this.actionGroups[g];
    let n = 0;
    if (list && list.length) {
      for (const a of list.slice()) if (this.doAction(a.part, a.action, ev)) n++;
    } else if (g === 'gear') {
      if (this._legs.length) { this.toggleLegs(); n += this._legs.length; }
      if (this.hasGear) { this.toggleGear(); n++; }
    } else if (g === 'lights') {
      if (this._lights.length) { this.toggleLights(); n = this._lights.length; }
    } else if (g === 'brakes') {
      this.toggleBrakes(); n = 1;
    } else if (g === 'abort') {
      this.ctrl.throttle = 0; n = 1;
      for (const e of this._engines) if (e.part.ignited && e.part.def.engine.type !== 'solid') { e.part.ignited = false; n++; }
      this.estimateDeltaV();
    }
    ev.push({ type: 'actionGroup', vessel: this, group: g, count: n });
    return n;
  }
  /** Bind (or with action null, unbind) a part action to a group on this vessel in flight. */
  setGroupAction(group, partId, action) {
    const g = String(group).toLowerCase();
    if (!ACTION_GROUPS.includes(g) || !this.parts.has(partId)) return false;
    const list = (this.actionGroups[g] || []).filter(a => !(a.part === partId && (action === null || a.action === action)));
    if (action !== null) {
      if (!partActions(this.parts.get(partId).def).some(a => a.id === action)) return false;
      list.push({ part: partId, action });
    }
    if (list.length) this.actionGroups[g] = list; else delete this.actionGroups[g];
    return true;
  }



  /**
   * Highest skin temperature, as a fraction of the part's limit, that a steady heating flux (W/m²) would bring any
   * part to with the vessel flying along its own axis, tail first or nose first: _stepFlight's equilibrium rule.
   */
  /**
   * The heating flux the most exposed part takes, per unit of the reference flux (k·√ρ·v³ on a 1 m nose), flying along
   * the vessel's own axis: game scale, shape and shadow included (the same rule as axialHeatRatio). The flight screen
   * shows fluxes in these terms, the same ones the heat-load record adds up.
   */
  axialHeatFactor(tailFirst = true) {
    let worst = 0;
    for (const p of this._list) {
      const ex = Math.max(TUNING.HEAT_LEE, 1 - this._shadeAt(p, 0, tailFirst ? -1 : 1, 0) / (1 - SHADOW_KEEP));
      let q;
      if (p._stack) q = Math.max((tailFirst ? p._eDown / Math.sqrt(p._hRd) : p._eUp / Math.sqrt(p._hRu)), TUNING.HEAT_LEE / Math.sqrt(p._hRs));
      else q = TUNING.HEAT_RADIAL_AX / Math.sqrt(p._hRs);
      if (q * ex > worst) worst = q * ex;
    }
    return TUNING.HEAT_SCALE * worst;
  }
  axialHeatRatio(flux, tailFirst = true, tRec = Infinity) {
    const qs = flux * TUNING.HEAT_SCALE;
    if (!(qs > TUNING.HEAT_MIN_FLUX)) return 0;
    let worst = 0;
    const es = TUNING.HEAT_EMIS * SIGMA, t4 = TUNING.AMBIENT_T ** 4;
    for (const p of this._list) {
      const ex = Math.max(TUNING.HEAT_LEE, 1 - this._shadeAt(p, 0, tailFirst ? -1 : 1, 0) / (1 - SHADOW_KEEP));
      let q;
      if (p._stack) q = Math.max((tailFirst ? p._eDown / Math.sqrt(p._hRd) : p._eUp / Math.sqrt(p._hRu)), TUNING.HEAT_LEE / Math.sqrt(p._hRs));
      else q = TUNING.HEAT_RADIAL_AX / Math.sqrt(p._hRs);
      const qj = qs * q * ex;
      let T = Math.sqrt(Math.sqrt(t4 + qj / es));
      if (tRec < Infinity) {
        // with the wall factor: es (T^4 - t4) = qj (1 - T / tRec), by Newton's method from the cold-wall answer
        if (T > tRec) T = tRec;
        for (let k = 0; k < 6; k++) { const T3 = T * T * T; T -= (es * (T3 * T - t4) - qj * (1 - T / tRec)) / (4 * es * T3 + qj / tRec); }
      }
      if (p.def.heatshield && p.res.ablator > 0 && T > TUNING.ABLATE_TEMP) T = TUNING.ABLATE_TEMP;
      const r = T / p.def.maxTemp;
      if (r > worst) worst = r;
    }
    return worst;
  }
  /**
   * Drag area (m²) of the whole vessel flying straight along its own axis with no spin, tail first (the engine
   * end into the wind) or nose first, at a Mach number: the drag force is then q · area. It adds up the same
   * per-part terms _stepFlight does for that attitude (the two drag curves, the wake, the Newtonian share and
   * shadow), so a point-mass prediction made with it follows the flight.
   */
  axialDragAt(mach, tailFirst = true) {
    const riseB = dragRise(mach, 1), riseS = dragRise(mach, 0), wake = wakeFraction(mach), wN = newtonWeight(mach), wC = 1 - wN;
    const wS = shadowWeight(mach) * (1 - SHADOW_KEEP), mf = machDrag(mach), choke = gridChoke(mach);
    const cpN = wN > 0 ? pitotCp(mach, this.body.atmo ? this.body.atmo.gamma : 1.4) : 0, uy = tailFirst ? -1 : 1;
    let a = 0;
    for (const p of this._list) {
      const d = p.def;
      let keep = 1;
      if (wS > 0 && p._sh) {
        let shade = 0;
        for (const c of p._sh) {
          const dx = p.pos.x - c.pos.x, dy = p.pos.y - c.pos.y, dz = p.pos.z - c.pos.z, along = -dy * uy;
          if (along <= 0) continue;
          const far = along / (2 * c._rM);
          if (far >= SHADOW_FAR) continue;
          let sIn = 1 + (c._rM - Math.sqrt(dx * dx + dz * dz) - p._rM) / (0.5 * p._rM);
          if (sIn <= 0) continue;
          if (sIn > 1) sIn = 1;
          if (far > SHADOW_NEAR) sIn *= (SHADOW_FAR - far) / (SHADOW_FAR - SHADOW_NEAR);
          if (sIn > shade) shade = sIn;
        }
        keep = 1 - wS * shade;
      }
      if (p._stack) {
        const mU = riseS + (riseB - riseS) * p._bUp, mD = riseS + (riseB - riseS) * p._bDown;
        let f = wC * (tailFirst ? p._aDown * mD + wake * p._aUp * mU : p._aUp * mU + wake * p._aDown * mD);
        if (wN > 0) f += wN * cpN * Math.abs(p._nt[tailFirst ? (NEWTON_ROWS - 1) * 3 : 0]);
        a += f * keep;
      } else if (p._wArea > 0) a += p._wArea * wingCoefficients(tailFirst ? Math.PI : 0, p._wSlope, p._wStall, _cf, mach, riseS, p._grid ? choke : 0)[1] * keep;
      else if (p._flap) a += (d.aRad || 0) * riseB * keep;      // edge on, as in flight
      else {
        let aR = p._aRad; if (d.wheel && !p.deployed) aR = 0; else if (d.airbrake && p.deployed) aR += d.airbrake.area;
        if (p._aAx >= 0) aR = p._aAx;           // a folded array meets air along the stack with its end face, as in flight
        a += aR * riseB * keep;
      }
    }
    return a;
  }
  /** The same at low speed (below Mach 0.7). */
  axialDragArea(tailFirst = true) { return this.axialDragAt(0, tailFirst); }
  /** axialDragAt sampled at Mach 0, 0.1, ... 12, for a predictor to interpolate in. */
  axialDragTable(tailFirst = true) {
    const t = new Float64Array(121);
    for (let i = 0; i <= 120; i++) t[i] = this.axialDragAt(i / 10, tailFirst);
    return t;
  }
  /** Choose an engine's mode (an index into its def.engine.modes): which rings of a cluster burn (0 is all of them),
   *  or how a dual-cycle engine burns (0 breathing air, 1 as a rocket). */
  setEngineMode(partId, mode, ev = []) {
    const p = this.parts.get(partId), en = p && p.def.engine;
    if (!en || !en.modes || !en.modes[mode] || (p.mode || 0) === mode) return false;
    p.mode = mode;
    ev.push({ type: 'engineMode', vessel: this, part: p, mode, name: en.modes[mode].name });
    this.estimateDeltaV();
    return true;
  }
  /** Would the engines push right now (ignited, fed, and throttled up)? */
  wouldThrust() {
    for (const e of this._engines) {
      const p = e.part;
      if (!p.ignited || p.flameout) continue;
      if (p.def.engine.type === 'solid') { if (p.res.solid > 0) return true; continue; }
      if (engineNow(p.def, p.mode).type === 'jet' && !(p._jf > 0) && p._jf !== undefined) continue;
      if (this.ctrl.throttle > 0 && feedAvail(e.tanks, e.prop) > 0) return true;
    }
    return false;
  }
  /** Vacuum thrust (N) and exhaust velocity (m/s) of the engines that can burn now at full throttle. */
  enginePower() {
    let F = 0, mdot = 0;
    for (const e of this._engines) {
      const p = e.part, en = engineNow(p.def, p.mode);
      if (!p.ignited) continue;
      const fed = en.type === 'solid' ? p.res.solid > 0 : feedAvail(e.tanks, e.prop) > 0;
      if (!fed) continue;
      if (en.type === 'jet') {       // a jet only counts where it can breathe
        const jf = p._jf === undefined ? jetFactor(p.def, this.body, this.altitude || 0, this.mach || 0) : p._jf;
        if (!(jf > 0)) continue;
        F += en.thrust * 1000 * jf; mdot += en.thrust * 1000 * jf / (Math.max(en.ispAtm, en.ispVac) * G0);
        continue;
      }
      F += en.thrust * 1000; mdot += en.thrust * 1000 / (en.ispVac * G0);
    }
    return { thrust: F, ve: mdot > 0 ? F / mdot : 0, mdot };
  }
  /** Seconds of full-throttle burn for `dv` with the engines burning now (Infinity if none). */
  burnTime(dv) {
    const { thrust, ve } = this.enginePower();
    if (!(thrust > 0)) return Infinity;
    return this.mass * ve / thrust * (1 - Math.exp(-Math.abs(dv) / ve));
  }

  // ------------------------------------------------------------------ orbit helpers
  getOrbit(t) {
    if (this.onRails && this.orbit) return this.orbit;
    // Called without a time: the vessel's state is as of the last telemetry update, so that is the epoch. (An
    // undefined epoch used to be cached with the orbit and poisoned every later reading of it.) A vessel that has
    // never been stepped has no time of its own: it gets an orbit from epoch 0 that is not kept.
    if (!Number.isFinite(t)) {
      if (!Number.isFinite(this._ut)) return this.orbit && this._orbitStamp === this._stamp && this._orbitBody === this.body ? this.orbit : Orbit.fromState(this.pos, this.vel, this.body.gm, 0);
      t = this._ut;
    }
    if (this.landed) this.syncLanded(t);
    if (!this.orbit || this._orbitStamp !== this._stamp || this._orbitBody !== this.body) {
      this.orbit = Orbit.fromState(this.pos, this.vel, this.body.gm, t);
      this._orbitStamp = this._stamp; this._orbitBody = this.body;
    }
    return this.orbit;
  }
  /** Remaining burn vector (inertial, m/s) of the first maneuver node, or null. */
  burnVector(t, out = new Vector3()) {
    const node = this.nodes[0];
    if (!node) return null;
    if (node.rem) { this._rebaseRem(node, t); return out.set(node.rem.x, node.rem.y, node.rem.z); }
    return this._planVector(t, node.t, node.dv, out);
  }
  /** A node's planned burn (inertial, m/s) on the present orbit: its three parts on the orbit's axes at `nodeT`. */
  _planVector(t, nodeT, dv, out = new Vector3()) {
    const o = this.getOrbit(t);
    let r, v;
    if (nodeT > t) { const s = o.stateAt(nodeT); r = s.r; v = s.v; } else { r = this.pos; v = this.vel; }
    const b = maneuverBasis(r, v);
    return out.set(0, 0, 0).addScaledVector(b.prograde, dv.prograde || 0).addScaledVector(b.normal, dv.normal || 0).addScaledVector(b.radial, dv.radial || 0);
  }
  /** Freeze what is left of a node as an inertial vector, remembering the plan it was taken from. No-op if frozen. */
  captureRem(node, t) {
    if (!node || node.rem) return;
    const bv = this._planVector(t, node.t, node.dv);
    node.rem = { x: bv.x, y: bv.y, z: bv.z };
    node.remFor = { t: node.t, prograde: node.dv.prograde || 0, normal: node.dv.normal || 0, radial: node.dv.radial || 0 };
  }
  /**
   * A node edited after its burn began (map handles, the delta-v field, a time shift): the frozen remainder follows
   * the edit, by the difference between the new plan and the old one on the present orbit. Without this the map
   * showed the edited plan while the navball, "delta-v remaining" and the programs kept flying the old burn.
   */
  _rebaseRem(node, t) {
    const f = node.remFor, d = node.dv;
    if (!f) { node.remFor = { t: node.t, prograde: d.prograde || 0, normal: d.normal || 0, radial: d.radial || 0 }; return; }
    if (f.t === node.t && f.prograde === (d.prograde || 0) && f.normal === (d.normal || 0) && f.radial === (d.radial || 0)) return;
    const was = this._planVector(t, f.t, f, new Vector3()), now = this._planVector(t, node.t, d, new Vector3());
    node.rem.x += now.x - was.x; node.rem.y += now.y - was.y; node.rem.z += now.z - was.z;
    node.remFor = { t: node.t, prograde: d.prograde || 0, normal: d.normal || 0, radial: d.radial || 0 };
  }
  addNode(t, dv) {
    const node = { t, dv: { prograde: dv.prograde || 0, normal: dv.normal || 0, radial: dv.radial || 0 } };
    this.nodes.push(node);
    this.nodes.sort((a, b) => a.t - b.t);
    return node;
  }
  removeNode(node) { const i = this.nodes.indexOf(node); if (i >= 0) this.nodes.splice(i, 1); }

  /** Called once per world step: refresh the cached guidance direction used by SAS 'maneuver' / 'target'. */
  updateGuidance(t, targetDir) {
    const mode = this.ctrl.sasMode;
    this._guideDir = null;
    const node = this.nodes[0];
    if (node) {
      const bv = this.burnVector(t, _d);
      this.nodeDv = bv.length();
      if (mode === 'maneuver' && this.nodeDv > 1e-6) this._guideDir = (this._guideVec || (this._guideVec = new Vector3())).copy(bv).normalize();
    } else this.nodeDv = 0;
    if ((mode === 'target' || mode === 'antiTarget') && targetDir) this._guideDir = (this._guideVec || (this._guideVec = new Vector3())).copy(targetDir).normalize();
  }

  _sasDirection(mode, out) {
    const pos = this.pos, vel = this.vel;
    switch (mode) {
      case 'prograde': return vel.lengthSq() > 1e-6 ? out.copy(vel).normalize() : null;
      case 'retrograde': return vel.lengthSq() > 1e-6 ? out.copy(vel).normalize().negate() : null;
      case 'normal': return out.crossVectors(pos, vel).lengthSq() > 1e-6 ? out.normalize() : null;
      case 'antinormal': return out.crossVectors(pos, vel).lengthSq() > 1e-6 ? out.normalize().negate() : null;
      case 'radialOut': case 'radialIn': {
        _a.crossVectors(pos, vel);
        if (_a.lengthSq() < 1e-6) return null;
        out.crossVectors(vel, _a).normalize();
        return mode === 'radialIn' ? out.negate() : out;
      }
      case 'srfPrograde': case 'srfRetrograde': {
        const wy = TAU / this.body.rotPeriod;
        out.set(vel.x - wy * pos.z, vel.y, vel.z + wy * pos.x);
        if (out.lengthSq() < 0.01) return out.copy(pos).normalize();
        out.normalize();
        return mode === 'srfRetrograde' ? out.negate() : out;
      }
      case 'up': return out.copy(pos).normalize();
      case 'direction': return this.sasDir.lengthSq() > 1e-9 ? out.copy(this.sasDir).normalize() : null;
      case 'maneuver': return this._guideDir ? out.copy(this._guideDir) : null;
      case 'target': case 'antiTarget': {
        const ti = this.targetInfo;
        if (ti) return mode === 'target' ? out.copy(ti.dir) : out.copy(ti.dir).negate();
        if (!this._guideDir) return null;
        return mode === 'target' ? out.copy(this._guideDir) : out.copy(this._guideDir).negate();
      }
      case 'relPrograde': case 'relRetrograde': {   // velocity relative to the target
        const ti = this.targetInfo;
        if (!ti || !(ti.relSpeed > 0.02)) return null;
        out.copy(ti.relVel).normalize();
        return mode === 'relRetrograde' ? out.negate() : out;
      }
      default: return null;
    }
  }

  // ------------------------------------------------------------------ systems (engines, power, control check)
  // Returns the total thrust (N). Fills this._thr = {tx, tz, gim} (torque from off-axis thrust, gimbal authority).
  _systems(dt, pAtm, ev) {
    // --- command / power
    let ctl = false, drain = 0, probe = false;
    for (const p of this._commands) {
      const c = p.def.command;
      if (c === 'eva') ctl = true;
      else if (c === 'crew') { if (p.crew.length) ctl = true; }
      else { probe = true; drain += p.def.elecDrain || 0; }
    }
    if (probe) {
      const need = drain * dt;
      if (this._drain('elec', need) >= need * 0.999 && this._total('elec') > 0) ctl = true;
    }
    this.controllable = ctl;
    if (this._solar.length && this.sunlit) {
      let rate = 0;
      const sd = this.sunDir;
      for (const p of this._solar) {
        const so = p.def.solar;
        if (!p.deployed && !so.fixed) continue;
        let f = 1;
        if (sd && (so.fixed || so.tracking === false)) {      // a fixed panel only works facing the sun; tracking panels turn to it
          _a.set(p._ox, 0, p._oz).applyQuaternion(this.q);
          f = Math.max(0, _a.dot(sd));
        }
        rate += so.rate * f;
      }
      if (rate > 0) this._fill('elec', rate * this.sunScale * dt);
    }
    if (this._gens.length) {
      let rate = 0;
      for (const p of this._gens) {
        const g = p.def.generator || p.def.rtg;
        if (g.fuelUse > 0) {       // fuel cell: runs only while the batteries have room, and burns propellant
          const er = this.resources.elec;
          if (er && er.max > 0 && this._total('elec') >= er.max - 1e-6) continue;
          const need = g.fuelUse * dt;
          if (this._drain('fuel', need) < need * 0.999) continue;
          this._massDirty = true;
        }
        rate += g.rate || 0;
      }
      if (rate > 0) this._fill('elec', rate * dt);
    }
    if (this._lights.length) {
      let n = 0;
      for (const p of this._lights) if (p.deployed) n++;
      if (n) {
        const need = n * TUNING.LIGHT_EC * dt;
        if (this._drain('elec', need) < need * 0.5) for (const p of this._lights) p.deployed = false;
      }
    }
    if (this._labs.length && this.science.length) this.processLabs(dt, ev);
    // --- engines
    const throttle = clamp(this.ctrl.throttle || 0, 0, 1);
    let F = 0, Fabs = 0, tx = 0, ty = 0, tz = 0, gim = 0, maxF = 0, mdotSum = 0, burned = false, Flx = 0, Flz = 0;
    const com = this.com;
    for (const e of this._engines) {
      const p = e.part;
      p.thrust = 0; p.level = 0;
      if (!p.ignited) continue;
      const d = p.def, en = engineNow(d, p.mode), prop = e.prop;
      let full = engineThrust(d, pAtm, p.mode);
      let mdot = en.thrust * 1000 / (en.ispVac * G0);
      let level = 0;
      if (en.type === 'solid') {
        if (p.flameout) continue;
        const need = mdot * dt, have = p.res.solid;
        if (have <= need) {
          level = have / need; p.res.solid = 0; p.flameout = true;
          ev.push({ type: 'flameout', vessel: this, part: p });
        } else { p.res.solid = have - need; level = 1; maxF += full; }
        burned = true;
      } else {
        if (en.type === 'jet') {
          const jf = jetFactor(d, this.body, this._envAlt || 0, this._envMach || 0);
          p._jf = jf;
          full = en.thrust * 1000 * jf;
          mdot = full / (engineIsp(d, pAtm) * G0);
          if (!(jf > 0)) {
            if (throttle > 0 && !p.flameout) { p.flameout = true; ev.push({ type: 'flameout', vessel: this, part: p, reason: 'air' }); }
            continue;
          }
        }
        const avail = feedAvail(e.tanks, prop);
        if (avail <= 0) {
          if (throttle > 0 && !p.flameout) { p.flameout = true; ev.push({ type: 'flameout', vessel: this, part: p }); }
          continue;
        }
        p.flameout = false;
        maxF += full;
        if (throttle <= 0) continue;
        let power = 1;
        if (en.elecUse > 0) {       // electric engines throttle back when the batteries cannot keep up
          const needE = en.elecUse * throttle * dt;
          power = needE > 0 ? this._drain('elec', needE) / needE : 1;
          if (power < 0.999 && !(this._total('elec') > 0) && !p._starved) { p._starved = true; ev.push({ type: 'flameout', vessel: this, part: p, reason: 'power' }); }
          if (power >= 0.999) p._starved = false;
          if (!(power > 0)) continue;
        }
        const need = mdot * throttle * power * dt;
        let got;
        if (avail <= need) {
          got = avail;
          feedDrain(e.tanks, prop);
          p.flameout = true; ev.push({ type: 'flameout', vessel: this, part: p });
        } else {
          got = need;
          feedTake(e.tanks, prop, need);
        }
        level = need > 0 ? throttle * power * got / need : 0;
        burned = true;
      }
      const T = full * level;
      p.thrust = T; p.level = level;
      mdotSum += mdot * level; Fabs += T;
      const Ts = p.flip ? -T : T;      // a flipped engine (docked nose to nose) pushes the other way
      if (p._tilt) {   // a tilted engine pushes along its own axis
        const ax = T * p._ax, ay = T * p._ay, az = T * p._az, rx = p.pos.x - com.x, ry = p.pos.y - com.y, rz = p.pos.z - com.z;
        F += ay; Flx += ax; Flz += az;
        tx += ry * az - rz * ay; ty += rz * ax - rx * az; tz += rx * ay - ry * ax;
      } else {
        F += Ts;
        tx -= (p.pos.z - com.z) * Ts; tz += (p.pos.x - com.x) * Ts;
      }
      if (en.gimbal) gim += T * Math.sin(en.gimbal * Math.PI / 180) * Math.abs(p.pos.y - com.y);
    }
    if (burned) this._massDirty = true;
    this.thrust = Math.abs(F); this.maxThrust = maxF;
    this.isp = mdotSum > 0 ? Fabs / (mdotSum * G0) : 0;
    this._mdot = mdotSum;       // kg/s leaving through the engines during this step (see _stepFlight)
    this._thrTx = tx; this._thrTy = ty; this._thrTz = tz; this._gim = gim; this._thrFx = Flx; this._thrFz = Flz;
    return F;
  }

  /**
   * Science lab modules work through the stored experiment records: each record gains `lab` (0…1 progress) and,
   * once done, `bonus` (extra fraction of its science value, paid when the record is recovered or transmitted).
   * Needs a crew in the lab and electric charge. Called by simulate() and by the World for vessels on rails.
   */
  processLabs(dt, ev = null, free = false) {
    let rate = 0, mult = 1;
    for (const p of this._labs) {
      const lab = p.def.lab || {};
      if ((p.def.crew || 0) > 0 && !p.crew.length && lab.crew !== 0) continue;
      rate += lab.rate || 1; mult = Math.max(mult, lab.mult || 1);
    }
    if (!(rate > 0)) return 0;
    let rec = null;
    for (const r of this.science) if (!(r.lab >= 1)) { rec = r; break; }
    if (!rec) return 0;
    // `free`: on rails the power budget is not simulated; a vessel that can make power keeps its lab running
    if (free) { if (!(this._solar.length || this._gens.length || this._total('elec') > 0)) return 0; }
    else { const need = TUNING.LAB_EC * dt; if (this._drain('elec', need) < need * 0.999) return 0; }
    rec.lab = Math.min(1, (rec.lab || 0) + TUNING.LAB_RATE * rate * dt);
    if (rec.lab >= 1) {
      rec.bonus = TUNING.LAB_BONUS * mult;
      if (ev) ev.push({ type: 'labDone', vessel: this, record: rec });
    }
    return 1;
  }

  // Torque command (cx, cy, cz in [−1,1]) and authority (ax, ay, az in N·m). Writes this.actuation and this._auth.
  _control(dt, qdyn, axial, tailFirst = false) {
    const c = this.ctrl, I = this.inertia;
    let ax = 0, ay = 0, az = 0;
    const eva = this.type === 'eva';
    const elec = eva ? 1 : this._total('elec');
    if (this._wheel > 0 && elec > 0) { ax = ay = az = this._wheel; }
    this._auW = ax;             // what makes the control torque (structure.js shares it out to those parts)
    ax += this._gim; az += this._gim;
    // a rover standing on its driven wheels steers with them: reaction wheels and thrusters leave pitch and yaw alone
    const rover = this._onWheels && this._driven > 0;
    if (rover) { ax = 0; az = 0; }
    let fx = 0, fy = 0, fz = 0;        // aerodynamic control authority: delivered by the surfaces themselves
    if (qdyn > 1 && this._wings.length) {
      const k = qdyn * axial * axial, mach = this._envMach || 0;
      if (mach > TUNING.GRID_FROM) {
        // above the speed of sound each surface keeps the slope linear theory leaves it; a lattice vane chokes near Mach 1
        const choke = gridChoke(mach);
        for (const p of this._wings) {
          if (!p._wCtl) continue;
          const g = (machSlope(p._wSlope, mach) / p._wSlope) * (p._grid ? 1 - TUNING.GRID_LIFT_LOSS * choke : 1) * k;
          fx += p._cax * g; fy += p._cay * g; fz += p._caz * g;
        }
      } else { fx = this._ctlAuth.x * k; fy = this._ctlAuth.y * k; fz = this._ctlAuth.z * k; }
      ax += fx; ay += fy; az += fz;
    }
    const rcsOn = c.rcs && this._rcsThrust > 0 && this._total('mono') > 0;
    this._auR = rcsOn;
    if (rcsOn) { ax += rover ? 0 : this._rcsAuth.x; ay += this._rcsAuth.y; az += rover ? 0 : this._rcsAuth.z; }
    // fly-by-wire limiter: never command more than MAX_ANG_ACC, however light the vessel is
    const lim = TUNING.MAX_ANG_ACC;
    let dx = ax - fx, dy = ay - fy, dz = az - fz;      // torque applied directly (wheels, gimbal, RCS)
    if (dx > I.x * lim) dx = I.x * lim;
    if (dy > I.y * lim) dy = I.y * lim;
    if (dz > I.z * lim) dz = I.z * lim;
    if (ax > I.x * lim) ax = I.x * lim;
    if (ay > I.y * lim) ay = I.y * lim;
    if (az > I.z * lim) az = I.z * lim;
    // angular acceleration (rad/s²) a full command would give on each axis right now (guidance scales its gains by it)
    this.ctrlAccel.set((dx + fx) / I.x, (dy + fy) / I.y, (dz + fz) / I.z);
    let cx = 0, cy = 0, cz = 0;
    if (this.controllable) {
      const mx = clamp(c.pitch || 0, -1, 1), my = clamp(c.roll || 0, -1, 1), mz = -clamp(c.yaw || 0, -1, 1);
      const manual = Math.abs(mx) > 0.01 || Math.abs(my) > 0.01 || Math.abs(mz) > 0.01;
      cx = mx; cy = my; cz = mz;
      // Standing on its feet (or its hull) with the engines shut down, the attitude hold lets go. Reaction wheels
      // strong enough to turn a lander in space hold it up on one foot where gravity is weak: it then stood, and
      // was pinned, with three feet 10 to 30 cm in the air (Dray, Nym, Wend). The pilot's own stick still works.
      const standing = this.grounded && this._groundT > TUNING.GROUND_SIT_TIME && !this._onWheels && !(this._wheelSpan > 0) && !this._floating && !(c.throttle > 0) && !eva
        && (this._legsOn > 0 || this._stance > TUNING.STANCE_MIN);      // balanced on an engine bell it keeps its hold
      if (standing) { if (this._groundT > 2) this.sasTarget = null; }      // (a bounce is flown with the hold it came down with)
      else if (c.sas) {
        const w = this.w;
        const T = Math.max(TUNING.SAS_T, 2.5 * dt);
        // The hold's gain comes from what a full command really does: the direct torque within the limit plus what the
        // control surfaces give in this air (ctrlAccel). Before, it was told the limit alone (MAX_ANG_ACC) while the
        // surfaces gave whatever the air gave them: a falling booster's Lattice Vanes gave about forty times that in
        // roll, and the hold slammed them from stop to stop every step between Mach 2.9 and 1.2, the stage shaking
        // ±0.4 rad/s about its axis and the vanes dragging hard over.
        const alx = this.ctrlAccel.x, aly = this.ctrlAccel.y, alz = this.ctrlAccel.z;
        let ex = 0, ey = 0, ez = 0, track = true;
        const bankQ = c.sasMode === 'bankHold' ? this.bankAttitude(_qb) : c.sasMode === 'belly' ? this.bellyAttitude(_qb) : null;
        if (bankQ) {
          // roll keys turn the commanded bank; the hold does the flying on all three axes
          if (c.sasMode === 'bankHold' && Math.abs(my) > 0.01) { this.bank += my * TUNING.BANK_RATE * dt; if (this.bank > Math.PI) this.bank -= TAU; else if (this.bank < -Math.PI) this.bank += TAU; cy = 0; }
        }
        const dir = bankQ ? null : this._sasDirection(c.sasMode, _dir);
        if (bankQ) {
          _qi.copy(this.q).invert().multiply(bankQ);
          if (_qi.w < 0) { _qi.x = -_qi.x; _qi.y = -_qi.y; _qi.z = -_qi.z; _qi.w = -_qi.w; }
          const s = Math.hypot(_qi.x, _qi.y, _qi.z);
          if (s > 1e-12) { const ang = 2 * Math.atan2(s, _qi.w) / s; ex = _qi.x * ang; ey = _qi.y * ang; ez = _qi.z * ang; }
          this.sasTarget = null;
        } else if (dir) {
          _qi.copy(this.q).invert();
          dir.applyQuaternion(_qi);
          const s = Math.hypot(dir.x, dir.z), ang = Math.atan2(s, dir.y);
          if (s > 1e-9) { ex = dir.z / s * ang; ez = -dir.x / s * ang; } else if (dir.y < 0) ex = Math.PI;
          this.sasTarget = null;
        } else {
          if (manual) { this._sasCoast = true; this.sasTarget = null; }
          if (this._sasCoast && !manual && w.lengthSq() < 0.0009) this._sasCoast = false;
          if (this._sasCoast) track = false;
          else {
            if (!this.sasTarget) this.sasTarget = this.q.clone();
            _qi.copy(this.q).invert().multiply(this.sasTarget);
            if (_qi.w < 0) { _qi.x = -_qi.x; _qi.y = -_qi.y; _qi.z = -_qi.z; _qi.w = -_qi.w; }
            const s = Math.hypot(_qi.x, _qi.y, _qi.z);
            if (s > 1e-12) { const ang = 2 * Math.atan2(s, _qi.w) / s; ex = _qi.x * ang; ey = _qi.y * ang; ez = _qi.z * ang; }
          }
        }
        if (!track) { ex = ey = ez = 0; }
        if (Math.abs(mx) <= 0.01) cx = sasAxis(ex, w.x, alx, T);
        if (Math.abs(my) <= 0.01 || bankQ) cy = sasAxis(ey, w.y, aly, T);
        if (Math.abs(mz) <= 0.01) cz = sasAxis(ez, w.z, alz, T);
      } else this.sasTarget = null;
    }
    // body flaps: the fore and aft pairs share out pitch, the left and right pairs roll, and the diagonals yaw
    // (a folded flap is pushed away from the hull as well as downwind). The resting fold of each pair walks toward
    // the balance that leaves the pitch command at nothing, so the wheels and thrusters are not left holding it.
    if (this._flaps.length) {
      const live = qdyn > TUNING.FLAP_Q_MIN && this.controllable;
      if (live) this._flapTrim = clamp(this._flapTrim - cx * TUNING.FLAP_TRIM_RATE * dt, -TUNING.FLAP_REST, TUNING.FLAP_MAX - TUNING.FLAP_REST);
      const com = this.com, th = TUNING.FLAP_THROW, step = TUNING.FLAP_RATE * dt;
      for (const p of this._flaps) {
        if (!p._flap) continue;
        if (live) {
          const sy = p.pos.y > com.y ? 1 : -1, so = p._ox * 1 > 0 ? 1 : -1;
          p._foldCmd = clamp(TUNING.FLAP_REST + sy * this._flapTrim - th * cx * sy + TUNING.FLAP_ROLL * th * cy * so - TUNING.FLAP_YAW * th * cz * sy * so, 0, TUNING.FLAP_MAX);
        }
        const d = p._foldCmd - p.fold;
        p.fold += d > step ? step : d < -step ? -step : d;
      }
    }
    // consumables
    const use = (Math.abs(cx) + Math.abs(cy) + Math.abs(cz)) / 3;
    if (use > 0) {
      if (!eva && this._wheel > 0 && elec > 0) this._drain('elec', TUNING.WHEEL_EC * this._wheel / 1000 * use * dt);
      if (rcsOn) { this._drain('mono', this._rcsThrust * use * 0.5 / (this._rcsIsp * G0) * dt); this._massDirty = true; }
    }
    this.actuation.set(cx, cy, cz);
    this._tqx = cx * dx; this._tqy = cy * dy; this._tqz = cz * dz;
    // control surfaces follow the same command. Flying backwards (a booster coming down engine first) the same
    // deflection turns the vessel the other way, so the fly-by-wire reverses it; without this the attitude hold
    // drove a tail-first stage into a spin.
    // Only when it is meant to fly that way (the attitude being held points away from the airflow): an aeroplane
    // that stalls and slides back for a moment keeps the control sense its pilot and its autopilot expect.
    const rev = axial < 0 && tailFirst ? -1 : 1;
    for (const p of this._wings) {
      if (!p._wCtl) continue;
      const d = rev * (p._kp * cx + p._kr * cy + p._ky * cz);
      p._defl = d > 1 ? 1 : d < -1 ? -1 : d;
    }
  }

  // ------------------------------------------------------------------ one physics sub-step
  /** Advance by dt. `ev` collects events. Works for flying and landed vessels (not for rails). */
  simulate(dt, ut, ev) {
    this._lastUt = ut;
    if (this.dead || !this._list.length) return;
    if (this.landed) this._stepLanded(dt, ut, ev);
    else if (this._nearGround && dt > TUNING.CONTACT_DT * 1.01 && this.type !== 'eva') {
      // stiff ground contact: take smaller steps while touching (or about to touch) the surface
      const n = Math.ceil(dt / TUNING.CONTACT_DT - 1e-9), h = dt / n;
      for (let i = 0; i < n && !this.dead && !this.landed; i++) {
        this._stepFlight(h, ut - dt + (i + 1) * h, ev);
        if (this._massDirty && !this.dead) this._updateMass(true);
        if (this.structure && this.structure.pending) break;
      }
    } else this._stepFlight(dt, ut, ev);
    if (this._massDirty && !this.dead) this._updateMass(true);
    const st = this.structure;
    if (st) { if (st.pending && !this.dead) this._breakJoints(ev); else if (this.landed) st.rest(dt); }
    if (this.ringDue && (this.ringDue.t -= dt) <= 0) this._shedRing(ev);
    if (this.hotDue && (this.hotDue.t -= dt) <= 0) this.finishHotStage(ev);
  }

  /** A hot-staging ring that is waiting out its delay lets go now. → true if one did. */
  finishHotStage(ev = []) {
    if (!this.hotDue) return false;
    const ring = this.parts.get(this.hotDue.id);
    this.hotDue = null;
    if (!ring || this.dead) return false;
    this._decouple(ring, ev); this.estimateDeltaV();
    return true;
  }

  _stepFlight(dt, ut, ev) {
    const body = this.body, pos = this.pos, vel = this.vel, q = this.q, w = this.w;
    const R = pos.length();
    const alt = R - body.radius;
    const rho = body.density(alt), pAtm = body.pressureAtm(alt);
    const wy = TAU / body.rotPeriod;
    const sx = vel.x - wy * pos.z, sy = vel.y, sz = vel.z + wy * pos.x;
    const speed2 = sx * sx + sy * sy + sz * sz, speed = Math.sqrt(speed2);
    const qdyn = 0.5 * rho * speed2;
    _qi.copy(q).invert();
    _ul.set(sx, sy, sz).applyQuaternion(_qi);
    const ux = _ul.x, uy = _ul.y, uz = _ul.z;

    this._envAlt = alt; this._envMach = speed / body.soundSpeed(alt);
    const thrust = this._systems(dt, pAtm, ev);
    // is the attitude hold asking for tail first? (retrograde, or a held direction more than 90° from the airflow)
    const cs = this.ctrl;
    const wantTail = !!cs.sas && speed > 1 && (cs.sasMode === 'retrograde' || cs.sasMode === 'srfRetrograde'
      || (cs.sasMode === 'direction' && this.sasDir && this.sasDir.x * sx + this.sasDir.y * sy + this.sasDir.z * sz < 0));
    this._control(dt, qdyn, speed > 1 ? uy / speed : 0, wantTail);
    const m = this.mass, com = this.com, c = this.ctrl;

    let Fx = this._thrFx || 0, Fy = thrust, Fz = this._thrFz || 0;
    let Tx = this._thrTx + this._tqx, Ty = (this._thrTy || 0) + this._tqy, Tz = this._thrTz + this._tqz;

    // --- translation thrusters (RCS / EVA jetpack)
    const sTy = this.pump ? this._pumpSettle() : 0;        // a running pump fires the thrusters along the stack itself
    if (this.controllable && (c.tx || c.ty || c.tz || sTy)) {
      const tx = clamp(c.tx, -1, 1), ty = clamp(c.ty || sTy, -1, 1), tz = clamp(c.tz, -1, 1);
      const use = Math.abs(tx) + Math.abs(ty) + Math.abs(tz);
      if (this.type === 'eva') {
        const need = TUNING.EVA_THRUST * use / TUNING.EVA_VE * dt;
        if (need > 0 && this._drain('evafuel', need) >= need * 0.999) {
          Fx += tx * TUNING.EVA_THRUST; Fy += ty * TUNING.EVA_THRUST; Fz += tz * TUNING.EVA_THRUST;
          this._massDirty = true;
        }
      } else if ((c.rcs || (sTy && !c.tx && !c.tz)) && this._rcsThrust > 0) {
        const need = this._rcsThrust * use / (this._rcsIsp * G0) * dt;
        if (need > 0 && this._drain('mono', need) >= need * 0.999) {
          Fx += tx * this._rcsThrust; Fy += ty * this._rcsThrust; Fz += tz * this._rcsThrust;
          this._massDirty = true;
        }
      }
    }
    const thrFx = Fx, thrFy = Fy, thrFz = Fz;
    // structural loads: every force below is also booked to the part it acts on (wrench about the centre of mass)
    const st = this.structure, SW = st ? st.wrench : null;
    if (st) st.begin();

    // --- parachute state machine
    // (height above the ground under it, as of the last step, not above the sea: a capsule coming down on high ground
    // must still be told to open fully before it gets there)
    if (this._chutes.length) this._updateChutes(rho, body.densityRatio(alt), qdyn, sx, sy, sz, speed, Number.isFinite(this.radarAlt) ? Math.min(this.radarAlt, alt - this._baseH) : alt - this._baseH, ev);

    // --- aerodynamics and heating
    let Ax = 0, Ay = 0, Az = 0, ATx = 0, ATy = 0, ATz = 0;
    this.aeroLocal.set(0, 0, 0);
    const flux = rho > 0 ? body.atmo.heatK * Math.sqrt(rho) * speed2 * speed : 0;
    this.heatFlux = flux;     // reference flux (1 m nose, physical); hotFlux below is what the hottest part takes
    const qs = flux * TUNING.HEAT_SCALE;
    const heating = qs > TUNING.HEAT_MIN_FLUX;
    const tEnv = rho > 0 ? body.temperature(alt) : TUNING.AMBIENT_T, tEnv4 = tEnv * tEnv * tEnv * tEnv;
    const emis = TUNING.HEAT_EMIS * SIGMA, hAir = rho > 0 ? TUNING.HEAT_AIR_H * Math.sqrt(rho) : 0;
    // the air can warm a skin no further than its own total temperature: the flux falls as the wall nears it
    const tRec = rho > 0 ? tEnv + speed2 / (2 * body.atmo.cp) : tEnv;
    this.recoveryTemp = tRec;
    let overheated = null, maxRatio = 0, hotFlux = 0, hotP = null;
    let airU = 0, airWorst = null, torn = null;
    if (!(rho > 1e-10 && speed2 > 0.01) && this._airSeen) {      // out of the air: nothing presses, and what was strained recovers
      let any = false;
      for (const p of this._list) if (p._rq > 0) { p._aq = 0; if (p._ad > 0) { p._ad = Math.max(0, p._ad - dt / STRUCT.HEAL_TIME); any = true; } }
      this._airSeen = any;
    }
    if (rho > 1e-10 && speed2 > 0.01) {
      this._airSeen = true;
      const list = this._list, n = list.length;
      const cxm = com.x, cym = com.y, czm = com.z;
      const uAx = uy / speed;
      const mach = this._envMach;
      // open panels keep the single drag-rise curve; wings and fins take the slender curve on their profile drag, the
      // supersonic slope cap and drag due to lift, and the shadow of the body (part D of the re-entry work)
      const choke = gridChoke(mach);
      const mf = mach <= 0.7 ? 1 : mach < 1.1 ? 1 + (mach - 0.7) * 2.5 * (TUNING.MACH_PEAK - 1)
        : mach < 2.5 ? TUNING.MACH_PEAK + (mach - 1.1) / 1.4 * (TUNING.MACH_HIGH - TUNING.MACH_PEAK) : TUNING.MACH_HIGH;
      // bodies: a blunt and a slender curve, a wake that fades, a Newtonian force that takes over, and shadow
      const riseB = dragRise(mach, 1), riseS = dragRise(mach, 0), wake = wakeFraction(mach);
      const wN = newtonWeight(mach), wC = 1 - wN, wS = shadowWeight(mach) * (1 - SHADOW_KEEP);
      const cpN = wN > 0 ? pitotCp(mach, body.atmo.gamma) : 0;
      const wux = ux / speed, wuy = uy / speed, wuz = uz / speed;
      const lat0 = Math.sqrt(Math.max(0, 1 - uAx * uAx));
      const hFace = heating ? Math.pow(Math.abs(uAx), TUNING.HEAT_FACE_EXP) : 0;
      const hSide = heating ? Math.max(TUNING.HEAT_LEE, TUNING.HEAT_SIDE * Math.pow(lat0, TUNING.HEAT_SIDE_EXP)) : 0;
      const tileCos = Math.cos(TUNING.TILE_ARC * Math.PI / 360);
      for (let i = 0; i < n; i++) {
        const p = list[i], d = p.def;
        const rx = p.pos.x - cxm, ry = p.pos.y - cym, rz = p.pos.z - czm;
        const vx = ux + (w.y * rz - w.z * ry), vy = uy + (w.z * rx - w.x * rz), vz = uz + (w.x * ry - w.y * rx);
        const v2 = vx * vx + vy * vy + vz * vz;
        if (v2 < 1e-6) continue;
        const Ax0 = Ax, Ay0 = Ay, Az0 = Az, ATx0 = ATx, ATy0 = ATy, ATz0 = ATz;
        const sp = Math.sqrt(v2), qd = 0.5 * rho * v2, qdm = qd * riseB;
        let fx = 0, fy = 0, fz = 0;
        // shadow: a part wholly inside the wake tube of a wider part upstream keeps a tenth of its force above
        // Mach 1.5. The tube runs back from the wider part along the motion and closes 2 to 4 diameters behind it.
        // A part whose windward edge stands half its own radius out of the tube is in the open.
        let keep = 1;
        if (wS > 0 && p._sh) {
          let shade = 0;
          const sh = p._sh, rp = p._rM;
          for (let j = 0; j < sh.length; j++) {
            const c = sh[j], dx = p.pos.x - c.pos.x, dy = p.pos.y - c.pos.y, dz = p.pos.z - c.pos.z;
            const along = -(dx * wux + dy * wuy + dz * wuz);
            if (along <= 0) continue;
            const far = along / (2 * c._rM);
            if (far >= SHADOW_FAR) continue;
            const perp = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
            let sIn = 1 + (c._rM - perp - rp) / (0.5 * rp);
            if (sIn <= 0) continue;
            if (sIn > 1) sIn = 1;
            if (far > SHADOW_NEAR) sIn *= (SHADOW_FAR - far) / (SHADOW_FAR - SHADOW_NEAR);
            if (sIn > shade) shade = sIn;
          }
          p._ex = 1 - shade; keep = 1 - wS * shade;
        } else p._ex = 1;
        if (p._stack) {
          const ca = vy / sp;
          const mU = riseS + (riseB - riseS) * p._bUp, mD = riseS + (riseB - riseS) * p._bDown;
          // classic: the leading face, a fraction of the trailing one for its wake, and the flank
          const kc = wC * keep;
          if (ca > 0) fy = -qd * (p._aUp * mU + wake * p._aDown * mD) * ca * kc; else fy = -qd * (p._aDown * mD + wake * p._aUp * mU) * ca * kc;
          // a blunt leading face rights itself (its centre of pressure moves to the windward edge) and damps pitching
          const rr = d.rTop > d.rBottom ? d.rTop : d.rBottom;
          const kR = TUNING.FACE_CP * qd * (ca > 0 ? p._sUp * mU : -p._sDown * mD) * Math.abs(ca) * rr / sp * kc;
          const kD = TUNING.FACE_DAMP * qdm * (p._aUp + p._aDown) * rr * rr / sp;
          ATx += kR * vz - kD * w.x; ATz -= kR * vx + kD * w.z;
          const k = qdm * p._aSide / sp * kc;
          fx = -k * vx; fz = -k * vz;
          if (wN > 0) {
            // Newtonian: the table gives the force along the axis and across it, and the moment about the part's centre
            newtonAt(p._nt, ca, _nw);
            const qc = qd * cpN * wN * keep, lat = Math.sqrt(vx * vx + vz * vz);
            fy += qc * _nw[0];
            if (lat > 1e-9 * sp) {
              const lx = vx / lat, lz = vz / lat, fn = qc * _nw[1], mn = qc * _nw[2];
              fx += fn * lx; fz += fn * lz;
              ATx -= mn * lz; ATz += mn * lx;
            }
          }
          ATx += ry * fz - rz * fy; ATy += rz * fx - rx * fz; ATz += rx * fy - ry * fx;
          Ax += fx; Ay += fy; Az += fz;
        } else if (p._wArea > 0) {
          // lifting surface: chord along the stack axis, span along the mount direction, normal n tangential
          const nx = p._oz, nz = -p._ox;
          const vn = vx * nx + vz * nz, vpl2 = vy * vy + vn * vn;
          if (p._tilt) {
            // tilted surface: same model in the part's own frame (chord = its +Y axis, normal and span as built)
            const vc = vx * p._ax + vy * p._ay + vz * p._az, vnt = vx * p._nx + vy * p._ny + vz * p._nz, v2 = vc * vc + vnt * vnt;
            if (v2 > 1e-8) {
              const vp = Math.sqrt(v2);
              let alpha = Math.atan2(-vnt, vc);
              if (p._defl) alpha += p._wTau * TUNING.CTRL_DEFLECT * p._defl;
              wingCoefficients(alpha, p._wSlope, p._wStall, _cf, mach, riseS, p._grid ? choke : 0);
              const qS = 0.5 * rho * v2 * p._wArea * keep;
              const L = qS * _cf[0], D = qS * _cf[1];
              const fn = (L * vc - D * vnt) / vp, fc = (-L * vnt - D * vc) / vp;
              const vs = vx * p._sx + vy * p._sy + vz * p._sz, ks = qd * p._wArea * 0.01 / sp * vs * keep;
              fx = fn * p._nx + fc * p._ax - ks * p._sx; fy = fn * p._ny + fc * p._ay - ks * p._sy; fz = fn * p._nz + fc * p._az - ks * p._sz;
              p._aoa = alpha; p._lift = L;
              Ax += fx; Ay += fy; Az += fz;
              ATx += ry * fz - rz * fy; ATy += rz * fx - rx * fz; ATz += rx * fy - ry * fx;
            }
          } else if (vpl2 > 1e-8) {
            const vpl = Math.sqrt(vpl2);
            let alpha = Math.atan2(-vn, vy);
            if (p._defl) alpha += p._wTau * TUNING.CTRL_DEFLECT * p._defl;
            wingCoefficients(alpha, p._wSlope, p._wStall, _cf, mach, riseS, p._grid ? choke : 0);
            const qS = 0.5 * rho * vpl2 * p._wArea * keep;
            const L = qS * _cf[0], D = qS * _cf[1];
            const fn = (L * vy - D * vn) / vpl;
            fy = (-L * vn - D * vy) / vpl;
            const vs = vx * p._ox + vz * p._oz, ks = qd * p._wArea * 0.01 / sp * vs * keep;   // a little skin friction along the span
            fx = fn * nx - ks * p._ox; fz = fn * nz - ks * p._oz;
            p._aoa = alpha; p._lift = L;
            Ax += fx; Ay += fy; Az += fz;
            ATx += ry * fz - rz * fy; ATy += rz * fx - rx * fz; ATz += rx * fy - ry * fx;
          }
        } else if (p._flap) {
          // body flap: the flat-plate force of the flow through its face, at the middle of the folded plate, and
          // its edge-on drag along the stack. The hinge is where the flat plate meets the hull.
          const cf = Math.cos(p.fold), sf = Math.sin(p.fold), ox = p._ox, oz = p._oz;
          const nx = -sf * ox + cf * p._lx, nz = -sf * oz + cf * p._lz;
          const hs = 0.5 * p._fSpan, ax = (cf - 1) * hs * ox + sf * hs * p._lx, az = (cf - 1) * hs * oz + sf * hs * p._lz;
          const qx = rx + ax, qz = rz + az;
          const pvx = ux + (w.y * qz - w.z * ry), pvz = uz + (w.x * ry - w.y * qx);
          const vn = pvx * nx + pvz * nz;
          const fn = -0.5 * rho * vn * Math.abs(vn) * p._fA * (TUNING.FLAP_CN + (TUNING.FLAP_CN_HYPER - TUNING.FLAP_CN) * wN) * keep;
          fx = fn * nx; fz = fn * nz; fy = -qdm * (d.aRad || 0) / sp * vy * keep;
          p._fN = fn;
          Ax += fx; Ay += fy; Az += fz;
          ATx += ry * fz - qz * fy; ATy += qz * fx - qx * fz; ATz += qx * fy - ry * fx;
        } else {
          let aR = p._aRad;
          if (d.wheel && !p.deployed) aR = 0;
          else if (d.airbrake && p.deployed) aR += d.airbrake.area;
          const k = qdm * aR / sp * keep;
          if (p._aAx >= 0) {
            // a flat package: each direction of the flow meets its own face (outward, along the stack, along the curve)
            const ox = p._ox, oz = p._oz, vo = vx * ox + vz * oz, vt = vz * ox - vx * oz, kt = k * p._aTan / aR;
            fx = -k * vo * ox + kt * vt * oz; fz = -k * vo * oz - kt * vt * ox; fy = -k * p._aAx / aR * vy;
          } else { fx = -k * vx; fy = -k * vy; fz = -k * vz; }
          Ax += fx; Ay += fy; Az += fz;
          ATx += ry * fz - rz * fy; ATy += rz * fx - rx * fz; ATz += rx * fy - ry * fx;
          if (p._pA > 0 && p.deployed) {
            // an open panel: the flat-plate force of the flow through its face, at the middle of its span
            const nx = p._oz, nz = -p._ox, vn = vx * nx + vz * nz;
            const f = -0.5 * rho * mf * TUNING.WING_PLATE_CD * p._pA * vn * Math.abs(vn);
            const pfx = f * nx, pfz = f * nz, ax = rx + p._ox * p._pArm, az = rz + p._oz * p._pArm;
            Ax += pfx; Az += pfz;
            ATx += ry * pfz; ATy += az * pfx - ax * pfz; ATz -= ry * pfx;
          }
        }
        if (p._rq > 0 && !(p._rqOpen || p.links.length > 1 || !d.decoupler)) p._aq = 0;      // (a clamp that holds nothing has nothing to sway)
        else if (p._rq > 0) {
          // air rating: the dynamic pressure of the flow across the part's own axis (or all of it, on an open panel)
          let qx = 0;
          if (p._rqOpen) { if (p.deployed) qx = qd; }
          else { const va = p._tilt ? vx * p._ax + vy * p._ay + vz * p._az : vy; qx = 0.5 * rho * Math.max(0, v2 - va * va); }
          const ru = qx / p._rq;
          p._aq = qx;
          if (ru > airU) { airU = ru; airWorst = p; }
          if (ru > 1) { p._ad += (ru - 1) * dt / STRUCT.AIR_FAIL_TIME; if (p._ad >= 1) { p._ad = 1; (torn || (torn = [])).push(p); } }
          else if (p._ad > 0) p._ad = Math.max(0, p._ad - dt / STRUCT.HEAL_TIME);
        }
        if (SW) { const k = i * 6; SW[k] = Ax - Ax0; SW[k + 1] = Ay - Ay0; SW[k + 2] = Az - Az0; SW[k + 3] = ATx - ATx0; SW[k + 4] = ATy - ATy0; SW[k + 5] = ATz - ATz0; }
        if (heating) {
          // the hottest of the leading face, the flank and the lee floor, each on its own effective nose radius
          let q, limit = d.maxTemp;
          if (p._stack) {
            const face = uAx > 0 ? p._eUp * hFace / Math.sqrt(p._hRu) : p._eDown * hFace / Math.sqrt(p._hRd);
            const side = hSide / Math.sqrt(p._hRs);
            q = face > side ? face : side;
            // a tiled side: when the wind falls on it, the flank answers to the tiles' limit
            if (d.tiles && side >= face && lat0 > 0.05 && -wuz / lat0 > tileCos) limit = d.tiles.maxTemp || TUNING.TILE_TEMP;
          } else {
            // a part on the hull's side meets the stream when its side is to the wind, and less of it along the hull
            const wind = wux * p._ox + wuz * p._oz;
            let f = TUNING.HEAT_RADIAL_AX * hFace;
            if (wind > 0) { const fw = Math.pow(wind, TUNING.HEAT_SIDE_EXP); if (fw > f) f = fw; }
            q = (f > TUNING.HEAT_LEE ? f : TUNING.HEAT_LEE) / Math.sqrt(p._hRs);
          }
          q *= qs * (p._ex > TUNING.HEAT_LEE ? p._ex : TUNING.HEAT_LEE);
          p._hq = q;
          let T = p.temp;
          const T3 = T * T * T;
          const qw = q * (1 - T / tRec);   // what the wall takes at its own temperature
          T += dt * (qw - emis * (T3 * T - tEnv4) - hAir * (T - tEnv)) / (p._hc + dt * (4 * emis * T3 + hAir + q / tRec));
          if (d.heatshield && p.res.ablator > 0) {
            // an ablating shield carries the heat off with its char: mass leaves in proportion to heat times area
            if (qw > 0) { const dm = Math.min(p.res.ablator, qw * p._hA * dt / TUNING.ABLATE_Q); p.res.ablator -= dm; this.ablated += dm; }
            if (T > TUNING.ABLATE_TEMP) T = TUNING.ABLATE_TEMP;
            this._massDirty = true;
          }
          p.temp = T;
          const ratio = T / limit;
          if (ratio > maxRatio) { maxRatio = ratio; hotFlux = qw > 0 ? qw : 0; hotP = p; }
          if (ratio > 1) (overheated || (overheated = [])).push(p.id);
        }
      }
      // keep explicit drag stable for flimsy debris: never remove more than half the speed in one step
      const fm = Math.sqrt(Ax * Ax + Ay * Ay + Az * Az);
      if (fm * dt > 0.5 * m * speed) { const s = 0.5 * m * speed / (fm * dt); Ax *= s; Ay *= s; Az *= s; ATx *= s; ATy *= s; ATz *= s; if (SW) for (let k = 0; k < SW.length; k++) SW[k] *= s; }
      Fx += Ax; Fy += Ay; Fz += Az; Tx += ATx; Ty += ATy; Tz += ATz;
      this.aeroLocal.set(Ax, Ay, Az);
    }
    // --- open parachutes: each canopy is a second body on the end of its lines (after the clamp above: this is implicit)
    if (this._chuteOpen) {
      if (rho > 1e-10 && this._chuteForces(dt, rho, ux, uy, uz, Fx, Fy, Fz, Tx, Ty, Tz, SW, ev)) {
        Fx += _pcf[0]; Fy += _pcf[1]; Fz += _pcf[2]; Tx += _pcf[3]; Ty += _pcf[4]; Tz += _pcf[5];
      } else { this.chuteTension = 0; this.chuteLoad = 0; }
    }
    if (heating) {
      if (!this._hot) { this.peakHeatFlux = 0; this.peakTempRatio = 0; this.heatLoad = 0; this.ablated = 0; }   // a new heating starts a new record
      this._hot = true; this.maxTempRatio = maxRatio; this.hotPart = hotP;
      if (maxRatio > this.peakTempRatio) this.peakTempRatio = maxRatio;
      if (flux > this.peakHeatFlux) this.peakHeatFlux = flux;
      this.heatLoad += hotFlux * dt;
      this.hotFlux = hotFlux;
    } else if (this._hot) {
      this.hotFlux = 0;
      // nothing heats: every skin radiates to its surroundings and, in air, is cooled by it
      let any = false;
      maxRatio = 0;
      for (const p of this._list) {
        let T = p.temp;
        const T3 = T * T * T;
        T += dt * (-emis * (T3 * T - tEnv4) - hAir * (T - tEnv)) / (p._hc + dt * (4 * emis * T3 + hAir));
        p.temp = T; p._hq = 0;
        if (T > tEnv + 40 && T > TUNING.AMBIENT_T + 40) any = true;
        maxRatio = Math.max(maxRatio, T / p.def.maxTemp);
      }
      this._hot = any; this.maxTempRatio = maxRatio; this.hotPart = null;
    }

    // --- ground and water contact (penalty springs, friction, wheels, buoyancy)
    let near = false;
    if (this.type !== 'eva' && alt < this._bound + 2 + (typeof body.terrainHeight === 'function' ? Math.max(body.maxElevation || 0, 0) + 50 : 0) && !(ut < this._gndSkip && ut > this._gndSkip - 30)) {
      // `ut` is the time at the END of this step; `pos` is still where the vessel is at its START. The ground turns
      // with the body (200 m/s at Verda's equator), so it has to be looked up at the start time: with `ut` the terrain
      // was sampled 2 m east of the vessel, which on a 9° slope is 30 cm of height (round 3: craft at rest stood
      // inside the hillside or above it by that much).
      const g = this._groundInfo(ut - dt);
      const clear = alt - (g.water ? g.sea : g.h) - this._bound - 2;
      this._gndSkip = clear > 200 ? ut + clear / (speed + 50) / 4 : 0;
      // boulders stand on the ground (core/boulders.js): the ones within reach, and how high the tallest stands
      const rocks = clear < 8 && !g.water && !g.deck ? this._rocksNear(ut - dt) : null;
      this._rocks = rocks && rocks.list.length ? rocks.list : null;
      if (clear < (this._rocks ? rocks.top : 0)) {
        near = true;
        if (this._contact(dt, ut, ev, g, alt, ux, uy, uz, speed)) return;      // parts were destroyed: start the step over next time
        Fx += this._cfx; Fy += this._cfy; Fz += this._cfz; Tx += this._ctx; Ty += this._cty; Tz += this._ctz;
      }
    }
    this._nearGround = near;
    if (!near && this._legLoad) { this._legLoad = false; for (const p of this._legs) { p._comp = 0; p._pen = 0; p._load = 0; p._x = 0; } }
    if (!near && (this.grounded || this._groundT > 0)) { this.grounded = false; this.groundContacts = 0; this.wheelsOnGround = 0; this._onWheels = false; this._groundT = 0; this._sleepT = 0; }
    if (!this.grounded) {
      this._airT += dt;
      if (this._airT > 1) this._touched = false;
      if (!this.launched && this._airT > 0.25) { this.launched = true; this.launchUt = ut; ev.push({ type: 'liftoff', vessel: this }); }
    } else if (!this.launched && this._onWheels && this.groundSpeed > 2) {
      // a vehicle that drives off has started its mission too (a rover never leaves the ground): 'rollout', not 'liftoff'
      this._rollT = (this._rollT || 0) + dt;
      if (this._rollT > 6) { this.launched = true; this.launchUt = ut; ev.push({ type: 'rollout', vessel: this }); }
    }

    // --- structure: what every joint carries for the vessel to move as these forces make it move
    if (st) {
      st.addLumped(thrFx - (this._thrFx || 0), thrFy - thrust, thrFz - (this._thrFz || 0));
      const u = st.solve(dt, Fx, Fy, Fz, Tx, Ty, Tz, m, this.inertia, w, TUNING.STRUCT_FAIL);
      if (u > STRUCT.WARN) { if (!st.warned) { st.warned = true; ev.push({ type: 'stress', vessel: this, util: u }); } }
      else if (u < STRUCT.WARN_RESET) st.warned = false;
      // parts the airflow has had for too long come away at the joint that holds them
      if (torn && TUNING.STRUCT_FAIL && TUNING.AERO_FAIL) {
        for (const p of torn) {
          const j = st.jointOf(p);
          p._ad = 0;
          if (!j || (st.pending && st.pending.includes(j))) continue;
          j.mode = 'airflow'; j.util = p._aq / p._rq; j.air = { part: p.id, name: p.def.name, q: p._aq, rated: p._rq, open: p._rqOpen };
          (st.pending || (st.pending = [])).push(j);
        }
      }
    }
    this.airUtil = airU; this.airWorst = airWorst;
    if (airU > STRUCT.WARN) { if (!this._airWarned) { this._airWarned = true; ev.push({ type: 'stress', vessel: this, util: airU, air: true }); } }
    else if (airU < STRUCT.WARN_RESET) this._airWarned = false;

    // --- integrate translation: kick-drift-kick with gravity re-evaluated
    // The propellant of this step has already left the tanks but `m` is still the mass at its start. Dividing the
    // forces by the mass at mid-step makes a burn second order in dt: it then delivers the rocket equation's
    // delta-v (with the start mass every burn came up short by dt/2 * ve * mdot * (1/m1 - 1/m0), ~0.01 to 0.1 %).
    const mMid = m - 0.5 * (this._mdot || 0) * dt;
    const im = 1 / (mMid > 0.5 * m ? mMid : m);
    _a.set(Fx * im, Fy * im, Fz * im);
    this.gForce = _a.length() / G0;
    this.axialAccel = _a.y;                                  // what a liquid in the tanks feels along the stack, m/s²
    if (this.pump) this._stepPump(dt, ev);
    _a.applyQuaternion(q);
    const gm = body.gm;
    let k = -gm / (R * R * R) * 0.5 * dt;
    vel.x += pos.x * k + _a.x * 0.5 * dt; vel.y += pos.y * k + _a.y * 0.5 * dt; vel.z += pos.z * k + _a.z * 0.5 * dt;
    pos.x += vel.x * dt; pos.y += vel.y * dt; pos.z += vel.z * dt;
    const R2 = pos.length();
    k = -gm / (R2 * R2 * R2) * 0.5 * dt;
    vel.x += pos.x * k + _a.x * 0.5 * dt; vel.y += pos.y * k + _a.y * 0.5 * dt; vel.z += pos.z * k + _a.z * 0.5 * dt;

    // maneuver-node bookkeeping: subtract the dv the engines delivered
    if ((thrFx || thrFy || thrFz) && this.nodes.length) {
      const node = this.nodes[0];
      if (!node.rem && Math.abs(node.t - ut) < Math.max(90, 1.5 * this.burnTime(this.nodeDv || 1))) this.captureRem(node, ut);
      if (node.rem) {
        this._rebaseRem(node, ut);
        _b.set(thrFx * im * dt, thrFy * im * dt, thrFz * im * dt).applyQuaternion(q);
        node.rem.x -= _b.x; node.rem.y -= _b.y; node.rem.z -= _b.z;
      }
    }

    // --- rotation (Euler's equations, diagonal inertia), stepped on angular momentum
    // With no torque the world-frame angular momentum L = R·I·ω is constant and only ω changes as the body turns.
    // Stepping ω by explicit Euler (ω += I⁻¹(τ − ω×Iω)·dt) gained energy every step, so a rolling rocket's wobble
    // grew without limit and a spinning stage could spin itself apart. Here L takes the torque kick, the body turns
    // by the ω that L gives at the half step (midpoint rule), and ω is read back from L: |L| is kept exactly and the
    // energy error is second order and bounded. Torque-free spin about the intermediate axis still flips.
    const I = this.inertia;
    _Lw.set(I.x * w.x + Tx * dt, I.y * w.y + Ty * dt, I.z * w.z + Tz * dt).applyQuaternion(q);
    omegaFrom(_Lw, q, I, _wb);
    turnBy(_qt.copy(q), _wb, 0.5 * dt);
    omegaFrom(_Lw, _qt, I, _wb);
    const wl2 = _wb.lengthSq();
    if (wl2 > TUNING.MAX_SPIN * TUNING.MAX_SPIN) _wb.multiplyScalar(TUNING.MAX_SPIN / Math.sqrt(wl2));
    turnBy(q, _wb, dt);
    omegaFrom(_Lw, q, I, w);
    const wl2b = w.lengthSq();
    if (wl2b > TUNING.MAX_SPIN * TUNING.MAX_SPIN) w.multiplyScalar(TUNING.MAX_SPIN / Math.sqrt(wl2b));
    this._stamp++;

    if (!(pos.x === pos.x && vel.x === vel.x && q.w === q.w)) {   // NaN guard
      this.dead = true;
      ev.push({ type: 'destroyed', vessel: this, reason: 'error' });
      return;
    }
    if (overheated) {
      this.destroyParts(overheated, ev, 'overheat');
      if (this.dead) return;
    }
    // --- ground contact
    if (this.type === 'eva') { if (R2 - body.radius - terrainAtPos(body, pos, ut) < this._bound) this._groundContact(ut, ev); return; }
    // --- coming to rest: a vessel that sits quietly on the ground (or floats quietly) is pinned to the surface
    if (this.grounded) {
      const sp2 = Math.hypot(vel.x - wy * pos.z, vel.y, vel.z + wy * pos.x);
      // Where gravity is weak everything is slow: a lander rocking from one pair of feet to the other on a small moon
      // never moves faster than "quiet" at home. Without the scale it was pinned in the middle of a rock, with feet
      // 10 to 30 cm in the air (Pell, Slate, Dray, Nym, Wend). Speeds on a rock go with the square root of gravity.
      // (All of this is for a craft on its legs. One standing on its hull, an engine bell say, is pinned as it always was:
      // the bell is one point here, and a tall stack balanced on a point would fall over while it waited.)
      const onLegs = this._legsOn > 0;
      const gs = this._onWheels || this._floating || !onLegs ? 1 : clamp(Math.sqrt(gm / (R2 * R2) / TUNING.SLEEP_G_REF), 0.04, 1);
      const calm = this._onWheels ? 0.06 : (this._floating ? 0.12 : TUNING.SLEEP_SPEED * gs);
      if (sp2 < calm && w.length() < TUNING.SLEEP_SPIN * (this._floating ? 0.4 : 1) * gs && !this._slipping && this._supported && !this._legMoving && !this._wantsAwake(thrust, null)) {
        this._sleepT += dt;
        // Balanced on a line (see `_stance`) it is not at rest, only slow: it is not pinned there. A craft set down
        // dead level stands on such a line exactly, and nothing in a computer disturbs it; nature would. Once a
        // second it gets the smallest of pushes about that line, and falls onto its other feet as a real one does.
        // (After STANCE_WAIT of this it is pinned anyway: something round that can find no footprint.)
        const edge = onLegs && !this._onWheels && !(this._wheelSpan > 0) && !this._floating && !(this._stance > TUNING.STANCE_MIN);
        if (edge) {
          this._edgeT = (this._edgeT || 0) + dt;
          if (this._edgeT > (this._nudgeT || 0) && this._rockAxis) { this._nudgeT = this._edgeT + 1; w.addScaledVector(this._rockAxis, TUNING.STANCE_NUDGE * Math.sqrt(gs)); }
        } else { this._edgeT = 0; this._nudgeT = 0; }
        if (this._sleepT >= TUNING.SLEEP_TIME * (this._floating ? 2.5 : 1) / Math.max(gs, 0.4) && (!edge || this._edgeT > TUNING.STANCE_WAIT / Math.max(gs, 0.25))) this._pin(ut);
      } else this._sleepT = 0;
    }
  }

  /**
   * Parachute stages. An armed parachute opens (reefed) once the air is thick enough to fill it, it is under the Mach
   * number it is built for, and the load of opening here on the mass it carries is inside what its lines hold; until
   * then `part.chuteWait` says what it waits for ('thin' | 'mach' | 'load'). A reefed one opens fully below its
   * `fullAlt` once the reefed stage has filled.
   */
  _updateChutes(rho, pAtm, qdyn, sx, sy, sz, speed, radar, ev) {
    let open = false, share = 0;
    const g = this.body.gm / this.pos.lengthSq();
    for (const p of this._chutes) {
      const st = p.deployed;
      if (st === 'armed' || st === 'drogue') {
        if (!share) for (const o of this._chutes) if (o.deployed === 'armed' || o.deployed === 'drogue' || o.deployed === 'semi' || o.deployed === 'full') share++;
        const spec = chuteSpec(p.def, TUNING.CHUTE_CD), gate = chuteGate(spec, pAtm, TUNING.CHUTE_MIN_PRESSURE, this._envMach, qdyn, rho, this.mass / share, g);
        if (st === 'drogue') {
          // under its drogue: the main comes out as soon as it may (and the drogue has had a moment to fill)
          open = true; p.chuteWait = gate === 'ok' ? null : gate;
          if (gate !== 'ok' || !p._c || p._c.t < CHUTE.DROGUE_MIN) continue;
        } else if (gate !== 'ok') {
          // too fast, too thin or too hard for the main: the pack's own drogue goes first if it may
          const dg = spec.drogue ? chuteGate(spec.drogue, pAtm, TUNING.CHUTE_MIN_PRESSURE, this._envMach, qdyn, rho, this.mass / share, g) : gate;
          p.chuteWait = spec.drogue ? (dg === 'ok' ? gate : dg) : gate;
          if (spec.drogue && dg === 'ok') {
            p.deployed = 'drogue'; p.deployT = 0; p._c = null; open = true;
            ev.push({ type: 'chute', vessel: this, part: p, state: 'drogue' });
          }
          continue;
        }
        p.chuteWait = null;
        p.deployed = 'semi'; p.deployT = 0; p._c = null; open = true;
        ev.push({ type: 'chute', vessel: this, part: p, state: 'semi' });
      } else if (st === 'semi' || st === 'full') {
        open = true;
        if (st === 'semi' && radar < p.def.chute.fullAlt && p._c) {
          // the last reefing line: cut when the reefed stage is all the way out, or sooner if the mouth has filled
          // and opening fully from here stays inside what the lines hold (a parachute opened low and slow)
          const spec = chuteSpec(p.def, TUNING.CHUTE_CD), c = p._c;
          if (!share) for (const o of this._chutes) if (o.deployed === 'armed' || o.deployed === 'drogue' || o.deployed === 'semi' || o.deployed === 'full') share++;
          if (!(p.deployT >= 1 || (c.s >= chuteFillDistance(spec, 'semi') && chuteDisreefLoad(spec, qdyn, rho, this.mass / share, c.cds, g) <= CHUTE.OPEN_MARGIN * spec.rated))) continue;
          c.from = c.cds;
          p.deployed = 'full'; p.deployT = 0; c.s = 0; c.t = 0;
          ev.push({ type: 'chute', vessel: this, part: p, state: 'full' });
        }
      } else if (p.chuteWait) p.chuteWait = null;
    }
    this._chuteOpen = open;
    if (!open && this.chuteTension) { this.chuteTension = 0; this.chuteLoad = 0; }
  }

  /**
   * Open canopies (docs/PARACHUTES.md). A canopy is a second body: a point on the end of a line of length L from the
   * pack, with the inertia of the air it carries (no weight) and drag on its own velocity through the air. The line
   * pulls on the craft along itself with whatever tension keeps the two that far apart, so the canopy trails where the
   * air puts it, the craft hangs and swings under it, and the load when it opens is whatever stopping the craft and
   * setting that air moving takes. A canopy fills by the distance it travels. Lines loaded past their rating tear.
   * The tension is solved for all canopies together, implicit in the speed along each line (a canopy can stop a light
   * craft in less than a step). → true, with the summed force and torque about the centre of mass in `_cf` (body frame).
   */
  _chuteForces(dt, rho, ux, uy, uz, Fx, Fy, Fz, Tx, Ty, Tz, SW, ev) {
    const list = _pcl; list.length = 0;
    for (const p of this._chutes) if (p.deployed === 'drogue' || p.deployed === 'semi' || p.deployed === 'full') list.push(p);
    const n = list.length;
    _pcf[0] = _pcf[1] = _pcf[2] = _pcf[3] = _pcf[4] = _pcf[5] = 0;
    if (!n) return false;
    const m = this.mass, I = this.inertia, w = this.w, com = this.com, q = this.q;
    const iM = 1 / m, iIx = 1 / I.x, iIy = 1 / I.y, iIz = 1 / I.z;
    _pcq.copy(q).invert();
    const R = this.pos.length();
    _pc1.copy(this.pos).multiplyScalar(-this.body.gm / (R * R * R)).applyQuaternion(_pcq);
    // what the craft does without its parachutes: linear and angular acceleration (body frame)
    const a0x = _pc1.x + Fx * iM, a0y = _pc1.y + Fy * iM, a0z = _pc1.z + Fz * iM;
    const al0x = Tx * iIx, al0y = Ty * iIy, al0z = Tz * iIz;
    // The air a canopy carries has inertia only against the air around it, and that air goes round with the planet
    // (held on its circle by the pressure around it, as it is held up). So the carried air resists acceleration
    // RELATIVE to the turning atmosphere: without this a canopy on a fast-spinning world would have to pull its
    // air round the planet's axis, which is several per cent of the line load of a light capsule on Verda.
    const wyB = TAU / this.body.rotPeriod;
    _pc2.set(-wyB * wyB * this.pos.x, 0, -wyB * wyB * this.pos.z).applyQuaternion(_pcq);
    const aax = _pc2.x, aay = _pc2.y, aaz = _pc2.z;
    const N = n * 16;
    if (_pcw.length < N) { _pcw = new Float64Array(N * 2); _pcA = new Float64Array(n * n * 4); _pcT = new Float64Array(n * 2); _pcb = new Float64Array(n * 2); }
    for (let i = 0; i < n; i++) {
      const p = list[i], d = p.def, spec = chuteStageSpec(chuteSpec(d, TUNING.CHUTE_CD), p.deployed), o = i * 16;
      const rx = p.pos.x - com.x, ry = p.pos.y - com.y + d.h / 2, rz = p.pos.z - com.z;
      const vax = ux + (w.y * rz - w.z * ry), vay = uy + (w.z * rx - w.x * rz), vaz = uz + (w.x * ry - w.y * rx);
      let c = p._c;
      if (!c) {
        // just out of the pack (or just loaded): it trails straight back along the air going past
        c = p._c = { ux: 0, uy: 0, uz: 0, wx: 0, wy: 0, wz: 0, s: 0, t: 0, from: undefined, ma: -1, cds: -1, T: 0, load: 0, peak: 0, dmg: 0, L: 1, shape: {} };
        // (a loaded game knows only how far the stage had come: put the distance and the clock where that is)
        if (p.deployed === 'full') c.s = p.deployT * chuteFillDistance(spec, 'full');
        else if (p.deployT > 0) {
          const f0 = CHUTE.REEF_FIRST;
          c.s = Math.min(1, p.deployT / f0) * chuteFillDistance(spec, 'semi'); c.t = p.deployT > f0 ? CHUTE.REEF_TIME * (p.deployT - f0) / (1 - f0) : 0;
        }
        const sp = Math.sqrt(vax * vax + vay * vay + vaz * vaz);
        if (sp > 0.5) _pc2.set(-vax / sp, -vay / sp, -vaz / sp); else _pc2.set(0, 1, 0);
        _pc2.applyQuaternion(q); c.ux = _pc2.x; c.uy = _pc2.y; c.uz = _pc2.z;
      }
      _pc2.set(c.ux, c.uy, c.uz).applyQuaternion(_pcq);
      const ex = _pc2.x, ey = _pc2.y, ez = _pc2.z;
      _pc2.set(c.wx, c.wy, c.wz).applyQuaternion(_pcq);
      const wlx = _pc2.x, wly = _pc2.y, wlz = _pc2.z;
      const vcx = vax + wlx, vcy = vay + wly, vcz = vaz + wlz, sp = Math.sqrt(vcx * vcx + vcy * vcy + vcz * vcz);
      // filling: by the distance the canopy has come through the air
      c.s += sp * dt; c.t += dt;
      const fill = p.deployed !== 'full' ? chuteReefProgress(spec, c.s, c.t) : Math.min(1, c.s / chuteFillDistance(spec, 'full'));
      p.deployT = fill;
      const cds = chuteDragArea(spec, chuteLaw(p.deployed), fill, c.from);
      if (cds !== c.cds) { c.cds = cds; chuteShape(spec, cds, c.shape); c.L = c.shape.L; }
      const ma = chuteAddedMass(spec, c.shape, rho), mdot = c.ma >= 0 && ma > c.ma ? (ma - c.ma) / dt : 0;
      c.ma = ma;
      const mi = ma > CHUTE.MIN_MASS ? ma : CHUTE.MIN_MASS;
      const kap = 0.5 * rho * sp * cds + mdot;             // drag, and the air newly taken along, per m/s of canopy speed
      // acceleration of the pack along the line without the parachutes: a0 + alpha0 x r + w x (w x r)
      const wr = w.x * rx + w.y * ry + w.z * rz, w2 = w.x * w.x + w.y * w.y + w.z * w.z;
      const px = a0x + (al0y * rz - al0z * ry) + w.x * wr - rx * w2, py = a0y + (al0z * rx - al0x * rz) + w.y * wr - ry * w2, pz = a0z + (al0x * ry - al0y * rx) + w.z * wr - rz * w2;
      const an = px * ex + py * ey + pz * ez, ar = an - (aax * ex + aay * ey + aaz * ez);
      const wl2 = wlx * wlx + wly * wly + wlz * wlz;
      _pcb[i] = -kap * (vcx * ex + vcy * ey + vcz * ez + dt * an) - mi * ar + mi * wl2 / c.L;
      const W = _pcw;
      W[o] = ex; W[o + 1] = ey; W[o + 2] = ez;
      W[o + 3] = ry * ez - rz * ey; W[o + 4] = rz * ex - rx * ez; W[o + 5] = rx * ey - ry * ex;      // r x e
      W[o + 6] = rx; W[o + 7] = ry; W[o + 8] = rz; W[o + 9] = kap; W[o + 10] = mi; W[o + 11] = c.L; W[o + 12] = W[o + 13] = W[o + 14] = 0;
    }
    // canopies side by side press on one another instead of passing through: each is a ball about its widest circle.
    // What that push does along a canopy's own line goes into its line (two canopies leaning apart each pull
    // drag / cos(lean), and together they hold up exactly their drag); the rest swings it, further down.
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const oi = i * 16, oj = j * 16, ci = list[i]._c, cj = list[j]._c, W = _pcw;
      const dx = W[oi + 6] + W[oi + 11] * W[oi] - W[oj + 6] - W[oj + 11] * W[oj], dy = W[oi + 7] + W[oi + 11] * W[oi + 1] - W[oj + 7] - W[oj + 11] * W[oj + 1], dz = W[oi + 8] + W[oi + 11] * W[oi + 2] - W[oj + 8] - W[oj + 11] * W[oj + 2];
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz), min = chuteReach(ci.shape) + chuteReach(cj.shape);
      if (dist >= min || dist < 1e-6) continue;
      const k = Math.min(W[oi + 10], W[oj + 10]) * CHUTE.CONTACT_W * CHUTE.CONTACT_W * (min - dist) / dist;
      W[oi + 12] += k * dx; W[oi + 13] += k * dy; W[oi + 14] += k * dz; W[oj + 12] -= k * dx; W[oj + 13] -= k * dy; W[oj + 14] -= k * dz;
    }
    if (n > 1) for (let i = 0; i < n; i++) { const o = i * 16; _pcb[i] += _pcw[o + 12] * _pcw[o] + _pcw[o + 13] * _pcw[o + 1] + _pcw[o + 14] * _pcw[o + 2]; }
    // tensions: (1 + (m_i + kap_i dt) C) T = b, C_ij = e_i.e_j / M + (r_i x e_i) . I^-1 (r_j x e_j). A line cannot push.
    const W = _pcw, A = _pcA, T = _pcT;
    let live = (1 << n) - 1;
    for (let pass = 0; pass <= n; pass++) {
      for (let i = 0; i < n; i++) {
        const oi = i * 16, gi = W[oi + 10] + W[oi + 9] * dt, on = (live >> i) & 1;
        for (let j = 0; j < n; j++) {
          const oj = j * 16;
          const cij = (W[oi] * W[oj] + W[oi + 1] * W[oj + 1] + W[oi + 2] * W[oj + 2]) * iM + W[oi + 3] * W[oj + 3] * iIx + W[oi + 4] * W[oj + 4] * iIy + W[oi + 5] * W[oj + 5] * iIz;
          A[i * n + j] = (i === j ? 1 : 0) + (on && ((live >> j) & 1) ? gi * cij : 0);
        }
        T[i] = on ? _pcb[i] : 0;
      }
      solveDense(A, T, n);
      let slack = 0;
      for (let i = 0; i < n; i++) if (T[i] < 0) { T[i] = 0; if ((live >> i) & 1) { live &= ~(1 << i); slack++; } }
      if (!slack) break;
    }
    let cfx = 0, cfy = 0, cfz = 0, ctx = 0, cty = 0, ctz = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 16, t = T[i];
      cfx += t * W[o]; cfy += t * W[o + 1]; cfz += t * W[o + 2];
      ctx += t * W[o + 3]; cty += t * W[o + 4]; ctz += t * W[o + 5];
    }
    // the pack's acceleration with the parachutes pulling, and each canopy's swing across its line
    const ax = a0x + cfx * iM, ay = a0y + cfy * iM, az = a0z + cfz * iM;
    const alx = al0x + ctx * iIx, aly = al0y + cty * iIy, alz = al0z + ctz * iIz;
    let worst = 0, sum = 0, torn = null;
    for (let i = 0; i < n; i++) {
      const p = list[i], c = p._c, o = i * 16, spec = chuteStageSpec(chuteSpec(p.def, TUNING.CHUTE_CD), p.deployed);
      const rx = W[o + 6], ry = W[o + 7], rz = W[o + 8], kap = W[o + 9], mi = W[o + 10], t = T[i], L = c.L;
      let ex = W[o], ey = W[o + 1], ez = W[o + 2];
      const vax = ux + (w.y * rz - w.z * ry), vay = uy + (w.z * rx - w.x * rz), vaz = uz + (w.x * ry - w.y * rx);
      const wr = w.x * rx + w.y * ry + w.z * rz, w2 = w.x * w.x + w.y * w.y + w.z * w.z;
      const px = ax + (aly * rz - alz * ry) + w.x * wr - rx * w2, py = ay + (alz * rx - alx * rz) + w.y * wr - ry * w2, pz = az + (alx * ry - aly * rx) + w.z * wr - rz * w2;
      // across the line: m_i w' = [ -kap (v_pack + w) - m_i a_pack ] perpendicular; implicit in w, in steps short
      // enough that a canopy streaming at Mach 3 on a short line turns into the wind without stepping past it
      _pc2.set(c.wx, c.wy, c.wz).applyQuaternion(_pcq);
      let wlx = _pc2.x, wly = _pc2.y, wlz = _pc2.z;
      const va = Math.sqrt(vax * vax + vay * vay + vaz * vaz);
      const sub = Math.min(16, Math.max(1, Math.ceil(va * dt / (0.25 * L)))), h = dt / sub;
      const dx0 = -kap * vax - mi * (px - aax) + W[o + 12], dy0 = -kap * vay - mi * (py - aay) + W[o + 13], dz0 = -kap * vaz - mi * (pz - aaz) + W[o + 14], den = 1 / (mi + h * kap);
      for (let k = 0; k < sub; k++) {
        const dn = dx0 * ex + dy0 * ey + dz0 * ez;
        wlx = (mi * wlx + h * (dx0 - dn * ex)) * den; wly = (mi * wly + h * (dy0 - dn * ey)) * den; wlz = (mi * wlz + h * (dz0 - dn * ez)) * den;
        ex += wlx * h / L; ey += wly * h / L; ez += wlz * h / L;
        const il = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez); ex *= il; ey *= il; ez *= il;
        const wn = wlx * ex + wly * ey + wlz * ez; wlx -= wn * ex; wly -= wn * ey; wlz -= wn * ez;
      }
      _pc2.set(ex, ey, ez).applyQuaternion(q); c.ux = _pc2.x; c.uy = _pc2.y; c.uz = _pc2.z;
      _pc2.set(wlx, wly, wlz).applyQuaternion(q); c.wx = _pc2.x; c.wy = _pc2.y; c.wz = _pc2.z;
      c.T = t; c.load = t / spec.rated; if (t > c.peak) c.peak = t;
      sum += t; if (c.load > worst) worst = c.load;
      if (c.load > 1) { c.dmg += (c.load - 1) * dt / CHUTE.FAIL_TIME; if (c.dmg >= 1 && TUNING.CHUTE_FAIL) (torn || (torn = [])).push(p); }
      else if (c.dmg > 0) c.dmg = Math.max(0, c.dmg - dt / STRUCT.HEAL_TIME);
      if (SW) {
        const k = this._list.indexOf(p) * 6;
        if (k >= 0) { SW[k] += t * W[o]; SW[k + 1] += t * W[o + 1]; SW[k + 2] += t * W[o + 2]; SW[k + 3] += t * W[o + 3]; SW[k + 4] += t * W[o + 4]; SW[k + 5] += t * W[o + 5]; }
      }
    }
    this.chuteTension = sum; this.chuteLoad = worst;
    if (torn) for (const p of torn) {
      const t = p._c.T, i = list.indexOf(p), o = i * 16;
      cfx -= t * W[o]; cfy -= t * W[o + 1]; cfz -= t * W[o + 2]; ctx -= t * W[o + 3]; cty -= t * W[o + 4]; ctz -= t * W[o + 5];
      if (SW) { const k = this._list.indexOf(p) * 6; if (k >= 0) { SW[k] -= t * W[o]; SW[k + 1] -= t * W[o + 1]; SW[k + 2] -= t * W[o + 2]; SW[k + 3] -= t * W[o + 3]; SW[k + 4] -= t * W[o + 4]; SW[k + 5] -= t * W[o + 5]; } }
      p._rated = chuteStageSpec(chuteSpec(p.def, TUNING.CHUTE_CD), p.deployed).rated;
      p.deployed = 'cut'; p.deployT = 0; p._c = null; this.chuteTension -= t;
      ev.push({ type: 'chute', vessel: this, part: p, state: 'cut', load: t, rated: p._rated });
    }
    _pcf[0] = cfx; _pcf[1] = cfy; _pcf[2] = cfz; _pcf[3] = ctx; _pcf[4] = cty; _pcf[5] = ctz;
    return true;
  }

  /**
   * An open parachute as the flight scene draws it: → out { stage, fill, cds (m² of drag area), shape (chuteShape),
   * x, y, z (unit vector from the pack to the canopy, in the vessel's own frame), load (0..1 of the line rating) },
   * or null while it is packed.
   */
  chuteView(p, out = {}) {
    if (!p || !p.def.chute || !(p.deployed === 'drogue' || p.deployed === 'semi' || p.deployed === 'full')) return null;
    const spec = chuteStageSpec(chuteSpec(p.def, TUNING.CHUTE_CD), p.deployed), c = p._c;
    out.stage = p.deployed; out.fill = p.deployT;
    out.cds = chuteDragArea(spec, chuteLaw(p.deployed), p.deployT, c ? c.from : undefined);
    out.shape = c && c.cds === out.cds ? c.shape : chuteShape(spec, out.cds, out.shape || {});
    if (c) { _pc2.set(c.ux, c.uy, c.uz).applyQuaternion(_pcq.copy(this.q).invert()); out.x = _pc2.x; out.y = _pc2.y; out.z = _pc2.z; out.load = c.load; }
    else { out.x = 0; out.y = 1; out.z = 0; out.load = 0; }
    return out;
  }

  /**
   * Terrain under the centre of mass: { h (m above the reference radius), n (unit normal, inertial), water (bool),
   * floor (solid ground height: the sea bed under water) }. Cached while the vessel has not moved.
   */
  _groundInfo(ut) {
    const body = this.body;
    const g = this._gnd || (this._gnd = { h: 0, floor: 0, water: false, n: new Vector3(), nb: new Vector3(0, 1, 0), dir: new Vector3(2, 0, 0), body: null, slope: 0 });
    const d = body.inertialToSurfaceDir(_a.copy(this.pos).normalize(), ut, _b);
    const R = body.radius;
    if (g.body !== body || g.dir.distanceToSquared(d) * R * R > 0.0025) {
      g.body = body; g.dir.copy(d);
      const relief = typeof body.terrainHeight === 'function';
      const h0 = relief ? terrainAt(body, d) : 0;
      let fit = h0;
      g.nb.copy(d);
      if (relief) {
        const e1 = _c.crossVectors(Y_AXIS, d);
        if (e1.lengthSq() < 1e-10) e1.set(1, 0, 0);
        e1.normalize();
        const e2 = _d.crossVectors(d, e1);
        let gx, gy;
        const span = this._wheelSpan || 0;
        if (span > 0) {
          // A vehicle on three or more wheels stands on the plane that best fits the ground under its wheels: heights
          // a wheel-span out on four sides, and the middle. A one-sided slope taken at the centre of mass makes
          // every ripple shorter than the wheelbase rock the whole plane, and a rover is thrown about by ground
          // it would in fact straddle.
          const eps = span;
          const hE = terrainAt(body, _e.copy(d).addScaledVector(e1, eps / R).normalize()), hW = terrainAt(body, _e.copy(d).addScaledVector(e1, -eps / R).normalize());
          const hN = terrainAt(body, _e.copy(d).addScaledVector(e2, eps / R).normalize()), hS = terrainAt(body, _e.copy(d).addScaledVector(e2, -eps / R).normalize());
          gx = (hE - hW) / (2 * eps); gy = (hN - hS) / (2 * eps);
          fit = (h0 + hE + hW + hN + hS) / 5;
        } else {
          // the slope across what the craft stands on: heights one base radius out on four sides (round 3: this was a
          // one-sided difference over 2 m, which on rough ground is not the slope the feet find; each contact point
          // now meets its own ground, see _contact, and the plane's normal is the direction the ground pushes in)
          const eps = clamp(this._baseR || 1, 0.75, 3);
          const hE = terrainAt(body, _e.copy(d).addScaledVector(e1, eps / R).normalize()), hW = terrainAt(body, _e.copy(d).addScaledVector(e1, -eps / R).normalize());
          const hN = terrainAt(body, _e.copy(d).addScaledVector(e2, eps / R).normalize()), hS = terrainAt(body, _e.copy(d).addScaledVector(e2, -eps / R).normalize());
          gx = (hE - hW) / (2 * eps); gy = (hN - hS) / (2 * eps);
        }
        // a deck is level, and what lies past its edge (the sea, far below) is not a slope under the craft
        g.deck = deckUnder(body, d);
        if (g.deck) { gx = 0; gy = 0; fit = h0; }
        g.nb.addScaledVector(e1, -gx).addScaledVector(e2, -gy).normalize();
        g.slope = Math.hypot(gx, gy);
      } else g.slope = 0;
      const water = relief ? (body.ocean && h0 < (body.seaLevel || 0) - 0.05) : (body.ocean && !!body.biomeAt(d).water);
      g.water = water; g.h = h0;
      g.sea = body.ocean ? (body.seaLevel || 0) : 0;
      g.floor = water && !relief ? -60 : (water ? h0 : fit);
    }
    body.surfaceDirToInertial(g.nb, ut, g.n);
    return g;
  }

  /**
   * The boulders this vessel could touch where it is: { list, top (m, the tallest of them above its ground) }.
   * Looked up again once it has moved three metres.
   */
  _rocksNear(ut0) {
    const body = this.body;
    const k = this._rk || (this._rk = { x: 1e30, y: 0, z: 0, body: null, list: [], top: 0, bound: 0 });
    if (!BOULDERS.solid) { k.list.length = 0; k.top = 0; k.body = null; return k; }
    const p = body.inertialToSurfaceDir(this.pos, ut0, _rl1);
    if (k.body !== body || k.bound !== this._bound || (p.x - k.x) ** 2 + (p.y - k.y) ** 2 + (p.z - k.z) ** 2 > 9) {
      k.body = body; k.bound = this._bound; k.x = p.x; k.y = p.y; k.z = p.z;
      bouldersNear(body, p.x, p.y, p.z, this._bound + 4, k.list);
      let top = 0;
      for (let i = 0; i < k.list.length; i++) if (k.list[i].top > top) top = k.list[i].top;
      k.top = top;
    }
    return k;
  }

  /** Is the player (or the machine) asking for something a pinned vessel cannot do? See the wake rules in the docs. */
  _wantsAwake(thrust, s) {
    const c = this.ctrl;
    if (this._wake) return true;
    const vehicle = s ? s.vehicle : this._onWheels;
    if (vehicle) {
      if (this._driven > 0 && Math.abs(this.driveInput()) > 0.01 && this._total('elec') > 0) return true;
      if (thrust > 0 && !c.brake && thrust > 0.02 * this.mass * this.body.surfaceG) return true;
      if (s && s.slope > TUNING.WHEEL_ROLL * 1.5 && !c.brake) return true;
    }
    if (this.controllable && this.type !== 'eva') {
      const m = Math.max(Math.abs(c.pitch || 0), Math.abs(c.yaw || 0), Math.abs(c.roll || 0));
      if (m > 0.5 && !(vehicle && this._driven > 0)) {
        const auth = this._wheel * (this._total('elec') > 0 ? 1 : 0) + (c.rcs && this._total('mono') > 0 ? this._rcsAuth.x : 0);
        if (auth > 0.3 * this.mass * this.body.surfaceG * Math.max(0.3, this._baseR)) return true;
      }
    }
    return false;
  }
  /** Drive command for powered wheels in [−1, 1]: `ctrl.drive`, or forward on pitch-down (W) when that is zero. */
  driveInput() {
    const c = this.ctrl;
    const d = c.drive ? c.drive : -(c.pitch || 0);
    return d > 1 ? 1 : d < -1 ? -1 : d;
  }

  /**
   * Ground / water contact for one step. Fills this._cfx… (force, local frame) and this._ctx… (torque).
   * Returns true if parts were destroyed (the caller abandons the step).
   */
  _contact(dt, ut, ev, g, alt, ux, uy, uz, speed) {
    const body = this.body, q = this.q, w = this.w, com = this.com, m = this.mass;
    _qi.copy(q).invert();
    const R = this.pos.length();
    _up.copy(this.pos).multiplyScalar(1 / R);
    const nL = _a.copy(g.n).applyQuaternion(_qi);
    const upL = _b.copy(_up).applyQuaternion(_qi);
    const nx = nL.x, ny = nL.y, nz = nL.z, upx = upL.x, upy = upL.y, upz = upL.z;
    // distance of the CoM from the ground plane (through the surface point under the CoM, with the terrain normal)
    const d0 = (alt - g.floor) * _up.dot(g.n);
    const gLoc = body.gm / (R * R);
    const pts = this._pts, list = this._list;
    // --- relief under each hull point (round 3). The ground plane above goes through the terrain under the CoM; a point
    // a metre or two from it stands on its own ground, which on rough or sloping terrain is tens of centimetres off that
    // plane: an upright lander had feet in the air or in the ground, and a craft lying on its side lay half a metre
    // inside the hill. `dh` is the true clearance of the point minus its clearance from the plane, measured where the
    // point is now and kept until the vessel has moved 3 cm or turned about half a degree. A vehicle standing on three
    // or more wheels keeps the plane fitted over its wheel footprint (see _groundInfo); water has no relief.
    const relief = !g.water && !(this._wheelSpan > 0) && typeof body.terrainHeight === 'function';
    if (relief) {
      const k = this._reliefKey || (this._reliefKey = { x: 1e30, y: 0, z: 0, q: new Quaternion(), n: -1, body: null });
      const ut0 = ut - dt;      // the time `pos` belongs to (see _stepFlight)
      const sd = body.inertialToSurfaceDir(_rl1.copy(this.pos), ut0, _rl1).multiplyScalar(R);      // body-fixed position (m): unchanged while it sits still
      const turn = 1 - Math.abs(k.q.x * q.x + k.q.y * q.y + k.q.z * q.z + k.q.w * q.w);
      if (k.body !== body || k.n !== pts.length || turn > 1e-5 || (sd.x - k.x) ** 2 + (sd.y - k.y) ** 2 + (sd.z - k.z) ** 2 > 0.0009) {
        k.body = body; k.n = pts.length; k.x = sd.x; k.y = sd.y; k.z = sd.z; k.q.copy(q);
        const cosS = _up.dot(g.n), Rb = body.radius;
        for (let i = 0; i < pts.length; i++) {
          const c = pts[i];
          const rx = c.x - com.x, ry = c.y - com.y, rz = c.z - com.z;
          _rl2.set(rx, ry, rz).applyQuaternion(q).add(this.pos);
          const len = _rl2.length();
          const hT = terrainAt(body, body.inertialToSurfaceDir(_rl2, ut0, _rl2).normalize());
          c.dh = (len - Rb - hT) * cosS - (d0 + rx * nx + ry * ny + rz * nz);
          // (on a deck, a point out past the edge has nothing under it: it keeps its real clearance and finds no support)
          if (!(c.dh === c.dh) || c.dh < -3 || (c.dh > 3 && !g.deck)) c.dh = 0;
        }
      }
    } else if (this._reliefKey && this._reliefKey.n !== -1) { this._reliefKey.n = -1; for (let i = 0; i < pts.length; i++) pts[i].dh = 0; }
    const SW = this.structure ? this.structure.wrench : null;      // structural loads: forces are booked to their parts too
    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0;
    let nPen = 0, support = 0, slipping = false, floating = false, wet = 0;
    for (let i = 0; i < list.length; i++) { const p = list[i]; p._tcP = p._tc; p._tc = false; p._tbP = p._tb; p._tb = false; p._wetP = p._wet; p._wet = false; p._hit = 0; p._hitN = -1; }
    // --- boulders (core/boulders.js). A point that has come down onto the top of one stands on it: the rock is its
    // ground, that much higher. A point that has run into the side of one is pushed back out along the rock's own
    // face (`side`, the forces are further down). The craft's axes and place in the body's own frame, at the time
    // `pos` belongs to:
    const rocks = this._rocks;
    let nSide = 0;
    let bX = 0, bY = 0, bZ = 0, m00 = 1, m01 = 0, m02 = 0, m10 = 0, m11 = 1, m12 = 0, m20 = 0, m21 = 0, m22 = 1;
    if (rocks) {
      const ut0 = ut - dt, a = body.rotationAngle(ut0), ca = Math.cos(a), sa = Math.sin(a);
      const P = this.pos; bX = P.x * ca - P.z * sa; bY = P.y; bZ = P.x * sa + P.z * ca;
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw);
      const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw);
      const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy);
      m00 = r00 * ca - r20 * sa; m01 = r01 * ca - r21 * sa; m02 = r02 * ca - r22 * sa;
      m10 = r10; m11 = r11; m12 = r12;
      m20 = r00 * sa + r20 * ca; m21 = r01 * sa + r21 * ca; m22 = r02 * sa + r22 * ca;
    }
    // --- pass 1: which hull points are below the ground / water, and how hard did they arrive
    // still rolling while two tyres carry it (or did a moment ago), even when a tail or wing tip already drags
    if (this.wheelsOnGround >= 2) this._rollUt = ut;
    const rolling = this._onWheels || ut - this._rollUt < 2;
    for (let i = 0; i < pts.length; i++) {
      const c = pts[i];
      const rx = c.x - com.x, ry = c.y - com.y, rz = c.z - com.z;
      let hp = d0 + rx * nx + ry * ny + rz * nz + (relief ? c.dh || 0 : 0);
      const vx = ux + (w.y * rz - w.z * ry), vy = uy + (w.z * rx - w.x * rz), vz = uz + (w.x * ry - w.y * rx);
      c.side = false;
      if (rocks && c.kind !== 2) {      // (a wheel meets a rock as a wheel: see the tyres below)
        const px = bX + m00 * rx + m01 * ry + m02 * rz, py = bY + m10 * rx + m11 * ry + m12 * rz, pz = bZ + m20 * rx + m21 * ry + m22 * rz;
        for (let j = 0; j < rocks.length; j++) {
          const b = rocks[j], ex = px - b.ox, ey = py - b.oy, ez = pz - b.oz;
          if (ex * ex + ey * ey + ez * ez > b.reach * b.reach || !boulderProbe(b, px, py, pz, 0, _bp)) continue;
          // the rock's face there, in the craft's axes
          const bx = m00 * _bp.nx + m10 * _bp.ny + m20 * _bp.nz, by = m01 * _bp.nx + m11 * _bp.ny + m21 * _bp.nz, bz = m02 * _bp.nx + m12 * _bp.ny + m22 * _bp.nz;
          const cs = bx * nx + by * ny + bz * nz;
          if (cs > 0.7) { const hb = _bp.d / cs; if (hb < hp) hp = hb; }
          else if (!c.side || _bp.d < c.bd) {
            c.side = true; c.bd = _bp.d; c.bx = bx; c.by = by; c.bz = bz;
          }
        }
        if (c.side) {
          nSide++;
          const p = c.p;
          if (!p._tbP && !p._tb && !c.skin) {
            const vn = vx * c.bx + vy * c.by + vz * c.bz;
            if (vn < 0) {      // closing on the rock: the blow counts in full, the slide along its face for a third
              const v2 = vx * vx + vy * vy + vz * vz, hit = Math.sqrt(vn * vn + (v2 - vn * vn) * 0.11);
              if (hit > p._hit) p._hit = hit;
              if (p._hitN >= 0 && -vn > p._hitN) p._hitN = -vn;
            }
          }
          p._tb = true;
        }
      }
      c.hp = hp; c.rx = rx; c.ry = ry; c.rz = rz;
      c.vx = vx; c.vy = vy; c.vz = vz;
      if (hp < 0 && !c.leg) {
        nPen++;
        const p = c.p;
        if (!p._tcP && !p._tc && !c.skin) {
          let hit = Math.sqrt(vx * vx + vy * vy + vz * vz);
          if (rolling) {       // a vehicle rolling on its wheels that brushes the ground scrapes: the sink rate counts in full, the slide for a third
            const vn = vx * nx + vy * ny + vz * nz;
            hit = Math.sqrt(vn * vn + (hit * hit - vn * vn) * 0.11);
            if (Math.abs(vn) > p._hitN) p._hitN = Math.abs(vn);
          }
          if (hit > p._hit) p._hit = hit;
        }
        p._tc = true;
      }
    }
    const bpts = this._bpts;
    if (g.water) {
      for (let i = 0; i < bpts.length; i++) {
        const c = bpts[i];
        const rx = c.x - com.x, ry = c.y - com.y, rz = c.z - com.z;
        const dep = g.sea - (alt + rx * upx + ry * upy + rz * upz) + c.rho;     // depth of the blob's underside
        c.dep = dep; c.rx = rx; c.ry = ry; c.rz = rz;
        if (dep > 0) {
          const vx = ux + (w.y * rz - w.z * ry), vy = uy + (w.z * rx - w.x * rz), vz = uz + (w.x * ry - w.y * rx);
          c.vx = vx; c.vy = vy; c.vz = vz;
          const p = c.p;
          if (!p._wetP && !p._wet && !p._tc) p._hit = Math.max(p._hit, Math.sqrt(vx * vx + vy * vy + vz * vz) / TUNING.WATER_TOL);
          p._wet = true; wet++;
        }
      }
    }
    // wheels (tyre contact): only the sink rate hurts them
    const wheels = this._wheels;
    let nW = 0, nWdown = 0;
    for (let i = 0; i < wheels.length; i++) {
      const p = wheels[i];
      p._loadP = p._load; p._load = 0;
      if (!p.deployed) continue;
      nWdown++;
      const rx = p._wx - com.x, ry = p._wy - com.y, rz = p._wz - com.z;
      let hp = d0 + rx * nx + ry * ny + rz * nz;
      // A tyre meets a boulder as a wheel does: its hub against the rock grown by the tyre's radius. So it rolls up
      // and over a stone lower than about that radius, and is stopped by a taller one. The rock is then what this
      // wheel stands on (`_rk`: its face there in the craft's axes, and how upright that face is).
      p._rk = false;
      if (rocks) {
        const rw = p.def.wheel.radius || 0.3, hz = rz + rw;
        const px = bX + m00 * rx + m01 * ry + m02 * hz, py = bY + m10 * rx + m11 * ry + m12 * hz, pz = bZ + m20 * rx + m21 * ry + m22 * hz;
        for (let j = 0; j < rocks.length; j++) {
          const b = rocks[j], ex = px - b.ox, ey = py - b.oy, ez = pz - b.oz, lim = b.reach + 1.8 * rw;
          if (ex * ex + ey * ey + ez * ez > lim * lim || !boulderProbe(b, px, py, pz, rw, _bp)) continue;
          if (_bp.d < hp) {
            hp = _bp.d; p._rk = true;
            p._rx = m00 * _bp.nx + m10 * _bp.ny + m20 * _bp.nz; p._ry = m01 * _bp.nx + m11 * _bp.ny + m21 * _bp.nz; p._rz = m02 * _bp.nx + m12 * _bp.ny + m22 * _bp.nz;
            p._rc = p._rx * nx + p._ry * ny + p._rz * nz;
          }
        }
      }
      p._hp = hp;
      if (hp < 0) {
        nW++;
        const onRock = p._rk && !p._tbP;
        if ((!p._tcP && !p._tc) || onRock) {
          const vx = ux + (w.y * rz - w.z * ry), vy = uy + (w.z * rx - w.x * rz), vz = uz + (w.x * ry - w.y * rx);
          const vn = p._rk ? vx * p._rx + vy * p._ry + vz * p._rz : vx * nx + vy * ny + vz * nz;
          // (a tyre that rolls onto a stone is struck only by what drives it into the stone's face)
          if (!p._rk || vn < 0) p._hit = Math.max(p._hit, Math.abs(vn));
        }
        p._tc = true; if (p._rk) p._tb = true;
      }
    }
    // landing legs: how far is each foot under the ground, and has the strut run out of travel
    const legs = this._legs;
    let nLt = 0, nLdown = 0, snapped = null;
    for (let i = 0; i < legs.length; i++) {
      const p = legs[i];
      p._load = 0;
      if (!p.deployed || p._lp0 === undefined) continue;
      nLdown++;
      let pen = 0, at = -1;
      for (let j = p._lp0, je = p._lp0 + p._lpN; j < je; j++) { const h = -pts[j].hp; if (h > pen) { pen = h; at = j; } }
      const penP = p._pen || 0;
      p._pen = pen; p._at = at;
      if (at < 0) { p._comp = 0; p._x = 0; continue; }
      nLt++;
      const c = pts[at];
      if (!p._tcP && !p._tc) { const hit = Math.sqrt(c.vx * c.vx + c.vy * c.vy + c.vz * c.vz); if (hit > p._hit) p._hit = hit; }
      p._tc = true;
      // the strut slides along the craft's axis; against ground that leans it has less travel, and none lying down
      const an = p._sg * ny, strokeN = p._stroke * (an > 0 ? an : 0);
      p._strokeN = strokeN;
      // How far the strut is closed (`_x`, along the ground normal). It closes as fast as the foot is driven into the
      // ground and no faster: a foot that is suddenly found deep under it (a leg unfolded while the craft stands on
      // its engine, a craft placed low) has not been loaded by anything, and a spring released from there would
      // throw a lander on a small moon tens of metres up. Such a leg takes up its load at LEG_EASE.
      const vn = c.vx * nx + c.vy * ny + c.vz * nz;
      // (in contact already, the strut follows the foot; at first contact it may be closed by what the speed of
      // arrival explains over one step)
      const want = pen < strokeN ? pen : strokeN, xP = p._x || 0;
      const can = Math.max(0, penP > 0 ? xP + (pen - penP) + TUNING.LEG_EASE * dt : (vn < 0 ? -1.5 * vn * dt : 0) + 0.005 + TUNING.LEG_EASE * dt);
      const x = want < can ? want : can;
      p._x = x; p._ease = want > can + 1e-9;
      if (pen > strokeN && x >= strokeN && xP < strokeN && an > 0.5) {
        p._bottomV = -vn;
        if (-vn > TUNING.LEG_BOTTOM_TOL * p.def.tolerance) (snapped || (snapped = [])).push(p.id);
        else if (-vn > 0.3) ev.push({ type: 'legBottom', vessel: this, part: p, speed: -vn });
      }
    }
    // --- crashes: parts that arrive faster than they can take are destroyed and soak up some of the speed
    let doomed = null, absorb = 0, all = false, hitMax = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!(p._hit > 0)) continue;
      if (p._hit > hitMax) hitMax = p._hit;
      const tol = p.def.tolerance;
      // a scrape while rolling (a tail strike, a wing tip) costs the part that touched; only a hard slam takes the whole craft
      if ((p._hitN >= 0 ? p._hitN : p._hit) > tol * TUNING.CRASH_ALL) all = true;
      else if (p._hit > tol) {
        (doomed || (doomed = [])).push(p.id);
        // what a part takes with it: its tolerance, but a leg only what it can take at the end of its stroke (a leg
        // good for 14 m/s used to stop the whole craft dead from 14 m/s: arriving faster was safer than slower)
        const soak = p.def.legs ? TUNING.LEG_BOTTOM_TOL * tol : tol;
        if (soak > absorb) absorb = soak;
      }
    }
    if (body.gas && (nPen || nW)) { this.destroyParts([...this.parts.keys()], ev, 'crushed'); return true; }
    if (all) { this.destroyParts([...this.parts.keys()], ev, 'crash'); return true; }
    if (doomed) {
      if (speed > 1e-6) {
        const f = Math.max(0, 1 - absorb / speed);
        const wy = TAU / body.rotPeriod, pos = this.pos, vel = this.vel;
        const sx = vel.x - wy * pos.z, sy = vel.y, sz = vel.z + wy * pos.x;
        vel.x -= sx * (1 - f); vel.y -= sy * (1 - f); vel.z -= sz * (1 - f);
      }
      this.destroyParts(doomed, ev, 'crash');
      return true;
    }
    // a leg that bottomed out too fast collapses. Its spring has already taken what it could: nothing more is
    // taken off the speed, and the craft comes down on what is left.
    if (snapped) {
      for (const id of snapped) ev.push({ type: 'legBroke', vessel: this, part: this.parts.get(id) });
      this.destroyParts(snapped, ev, 'crash');
      return true;
    }
    const touching = nPen > 0 || nW > 0 || wet > 0 || nLt > 0 || nSide > 0;
    if (touching && !this._touched) {
      this._touched = true;
      this._impact = speed;
      for (const p of this._chutes) if (p.deployed === 'drogue' || p.deployed === 'semi' || p.deployed === 'full') { p.deployed = 'cut'; p.deployT = 0; }
      ev.push({ type: g.water && wet > 0 ? 'splashed' : 'landed', vessel: this, speed: this._impact });
    }
    // --- pass 2: forces
    const W = TUNING.GROUND_W, kN = m * W * W, cN = 2 * TUNING.GROUND_ZETA * W * m;
    const kf = TUNING.FRICTION_RATE * m;
    const inv0 = nPen > 0 ? 1 / nPen : 0;
    const I = this.inertia, iIx = 1 / I.x, iIy = 1 / I.y, iIz = 1 / I.z;
    const wRho = TUNING.WATER_RHO;
    // how the points that carry load are spread over the ground (two axes across the normal): see `_stance`
    let t1x, t1y, t1z;
    if (Math.abs(nx) < 0.9) { t1x = 0; t1y = nz; t1z = -ny; } else { t1x = -nz; t1y = 0; t1z = nx; }
    { const l = Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z) || 1; t1x /= l; t1y /= l; t1z /= l; }
    const t2x = ny * t1z - nz * t1y, t2y = nz * t1x - nx * t1z, t2z = nx * t1y - ny * t1x;
    let sN = 0, sU = 0, sV = 0, sUU = 0, sVV = 0, sUV = 0;
    for (let i = 0; i < pts.length; i++) {
      const c = pts[i];
      let px = 0, py = 0, pz = 0;
      if (c.hp < 0 && !c.leg) {
        const vn = c.vx * nx + c.vy * ny + c.vz * nz;
        // the spring saturates a few centimetres in: deeper overlaps (a vessel placed inside the ground) ease out gently
        // effective mass seen by this point (a blow far from the centre of mass mostly turns the vessel)
        const ax = c.ry * nz - c.rz * ny, ay = c.rz * nx - c.rx * nz, az = c.rx * ny - c.ry * nx;
        const inv = inv0;
        // (on the way back out the damper is GROUND_REBOUND times firmer: what the ground gives back is what makes a
        // craft that has struck it hop, and where gravity is a fiftieth of home a hop of 0.8 m/s is a flight of metres)
        let N = (kN * (c.hp < -0.04 ? 0.04 : -c.hp) - cN * (vn > 0 ? TUNING.GROUND_REBOUND : 1) * vn / (1 + m * (ax * ax * iIx + ay * ay * iIy + az * az * iIz))) * inv0;
        if (N > 0) {
          const cap = 60 * m * gLoc + kN * 0.05;        // a single point never pushes harder than this
          if (N > cap) N = cap;
          support += N;
          { const u = c.rx * t1x + c.ry * t1y + c.rz * t1z, v = c.rx * t2x + c.ry * t2y + c.rz * t2z; sN++; sU += u; sV += v; sUU += u * u; sVV += v * v; sUV += u * v; }
          const tvx = c.vx - vn * nx, tvy = c.vy - vn * ny, tvz = c.vz - vn * nz;
          const vt = Math.sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
          px = N * nx; py = N * ny; pz = N * nz;
          if (vt > 1e-9) {
            const mu = c.kind === 1 ? TUNING.LEG_MU : TUNING.GROUND_MU;
            // like the damper, the viscous part is scaled by the effective mass at this point, so that a light vessel
            // with a wide stance (small roll inertia, long lever arms) does not chatter about its axis
            const ex = tvx / vt, ey = tvy / vt, ez = tvz / vt;
            const bx = c.ry * ez - c.rz * ey, by = c.rz * ex - c.rx * ez, bz = c.rx * ey - c.ry * ex;
            let F = kf * inv * vt / (1 + m * (bx * bx * iIx + by * by * iIy + bz * bz * iIz));
            if (F > mu * N) { F = mu * N; if (vt > 0.05) slipping = true; }
            const k = F / vt;
            px -= k * tvx; py -= k * tvy; pz -= k * tvz;
          }
        }
      }
      if (px || py || pz) {
        fx += px; fy += py; fz += pz;
        tx += c.ry * pz - c.rz * py; ty += c.rz * px - c.rx * pz; tz += c.rx * py - c.ry * px;        if (SW) { const k = c.p._si * 6, mx = c.ry * pz - c.rz * py, my = c.rz * px - c.rx * pz, mz = c.rx * py - c.ry * px; SW[k] += px; SW[k + 1] += py; SW[k + 2] += pz; SW[k + 3] += mx; SW[k + 4] += my; SW[k + 5] += mz; }
      }
    }
    // --- the sides of boulders: each point that is in one is pushed out along the rock's face, by the same spring
    // and damper as the ground's (shared among the points that are in a rock), with the same friction along it
    if (nSide) {
      const invS = 1 / nSide;
      for (let i = 0; i < pts.length; i++) {
        const c = pts[i];
        if (!c.side) continue;
        const bx = c.bx, by = c.by, bz = c.bz, dep = -c.bd;
        const vn = c.vx * bx + c.vy * by + c.vz * bz;
        const ax = c.ry * bz - c.rz * by, ay = c.rz * bx - c.rx * bz, az = c.rx * by - c.ry * bx;
        let N = (kN * (dep > 0.04 ? 0.04 : dep) - cN * (vn > 0 ? TUNING.GROUND_REBOUND : 1) * vn / (1 + m * (ax * ax * iIx + ay * ay * iIy + az * az * iIz))) * invS;
        if (!(N > 0)) continue;
        const cap = 60 * m * gLoc + kN * 0.05;
        if (N > cap) N = cap;
        const up = bx * nx + by * ny + bz * nz;
        if (up > 0) support += N * up;
        let px = N * bx, py = N * by, pz = N * bz;
        const tvx = c.vx - vn * bx, tvy = c.vy - vn * by, tvz = c.vz - vn * bz;
        const vt = Math.sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
        if (vt > 1e-9) {
          const ex = tvx / vt, ey = tvy / vt, ez = tvz / vt;
          const cx = c.ry * ez - c.rz * ey, cy = c.rz * ex - c.rx * ez, cz = c.rx * ey - c.ry * ex;
          let F = kf * invS * vt / (1 + m * (cx * cx * iIx + cy * cy * iIy + cz * cz * iIz));
          const mu = c.kind === 1 ? TUNING.LEG_MU : TUNING.GROUND_MU;
          if (F > mu * N) { F = mu * N; if (vt > 0.05) slipping = true; }
          const k = F / vt;
          px -= k * tvx; py -= k * tvy; pz -= k * tvz;
        }
        fx += px; fy += py; fz += pz;
        tx += c.ry * pz - c.rz * py; ty += c.rz * px - c.rx * pz; tz += c.rx * py - c.ry * px;
        if (SW) { const k = c.p._si * 6; SW[k] += px; SW[k + 1] += py; SW[k + 2] += pz; SW[k + 3] += c.ry * pz - c.rz * py; SW[k + 4] += c.rz * px - c.rx * pz; SW[k + 5] += c.rx * py - c.ry * px; }
      }
    }
    // --- landing legs: one spring and damper per leg, a hard stop at the end of the stroke, friction under the foot
    if (nLt) {
      const Wl = TUNING.LEG_W, kL = m * Wl * Wl / nLdown, cIn = 2 * TUNING.LEG_ZETA * Wl * m / nLdown, cOut = 2 * TUNING.LEG_ZETA_REBOUND * Wl * m / nLdown;
      const invL = 1 / nLt;
      let sDamp = 0, legsOn = 0;
      for (let i = 0; i < legs.length; i++) {
        const p = legs[i];
        if (!p.deployed || !(p._pen > 0) || p._at < 0) { if (p._comp) p._comp = 0; continue; }
        const c = pts[p._at], pen = p._pen, strokeN = p._strokeN;
        const vn = c.vx * nx + c.vy * ny + c.vz * nz;
        const comp = p._x;
        // the foot stands on the ground: the force acts there, not where the unloaded foot would be
        const rx = c.rx + nx * pen, ry = c.ry + ny * pen, rz = c.rz + nz * pen;
        // The spring is taken where the strut will be at mid-step (x + v dt/2). Taken at the start of the step it lags
        // the motion by half a step, which acts as negative damping (W dt / 2 against a ratio of 0.3) and the legs
        // closed deeper than the equation they stand for. At rest the two are the same.
        // While a leg is still taking up its load (`_ease`) the strut itself is opening at LEG_EASE.
        const vs = vn - (p._ease ? TUNING.LEG_EASE : 0), cL = vs < 0 ? cIn : cOut;
        let N = kL * (comp - 0.5 * vs * dt) - cL * vs;
        if (!(strokeN > 0)) N = 0;
        if (pen > strokeN && comp >= strokeN) {
          const ax = ry * nz - rz * ny, ay = rz * nx - rx * nz, az = rx * ny - ry * nx;
          const over = pen - strokeN;
          N += (kN * (over > 0.04 ? 0.04 : over) - cN * (vn > 0 ? TUNING.GROUND_REBOUND : 1) * vn / (1 + m * (ax * ax * iIx + ay * ay * iIy + az * az * iIz))) * invL;
        }
        const an = p._sg * ny;
        p._comp = an > 0.2 ? Math.min(comp / an, p._stroke) : 0;
        if (!(N > 0)) continue;
        const cap = 60 * m * gLoc + kN * 0.05;
        if (N > cap) N = cap;
        support += N;
        p._load = N;
        legsOn++;
        // (what the damper carries. Not N − k x: a leg on its stop, as every leg of a craft lying on its side is,
        // is held by the stop for good, and such a craft was never at rest: it crept downhill unpinned for ever)
        sDamp += Math.abs(cL * vs);
        { const u = rx * t1x + ry * t1y + rz * t1z, v = rx * t2x + ry * t2y + rz * t2z; sN++; sU += u; sV += v; sUU += u * u; sVV += v * v; sUV += u * v; }
        let px = N * nx, py = N * ny, pz = N * nz;
        const tvx = c.vx - vn * nx, tvy = c.vy - vn * ny, tvz = c.vz - vn * nz;
        const vt = Math.sqrt(tvx * tvx + tvy * tvy + tvz * tvz);
        if (vt > 1e-9) {
          const ex = tvx / vt, ey = tvy / vt, ez = tvz / vt;
          const bx = ry * ez - rz * ey, by = rz * ex - rx * ez, bz = rx * ey - ry * ex;
          let F = kf * invL * vt / (1 + m * (bx * bx * iIx + by * by * iIy + bz * bz * iIz));
          if (F > TUNING.LEG_MU * N) { F = TUNING.LEG_MU * N; if (vt > 0.05) slipping = true; }
          const k = F / vt;
          px -= k * tvx; py -= k * tvy; pz -= k * tvz;
        }
        fx += px; fy += py; fz += pz;
        tx += ry * pz - rz * py; ty += rz * px - rx * pz; tz += rx * py - ry * px;
        if (SW) { const k = p._si * 6; SW[k] += px; SW[k + 1] += py; SW[k + 2] += pz; SW[k + 3] += ry * pz - rz * py; SW[k + 4] += rz * px - rx * pz; SW[k + 5] += rx * py - ry * px; }
      }
      this._legLoad = true;
      this._legsOn = legsOn;
      // still creeping up (or down) on its dampers: the springs do not yet carry what the ground does
      this._legMoving = sDamp > 0.03 * m * (gLoc > 3 ? gLoc : 3);      // (3 m/s²: on the smallest moons the slow rocking of a craft at rest is more than 3 % of its weight)
    } else { this._legMoving = false; this._legsOn = 0; }
    // --- buoyancy and water drag
    if (g.water && wet > 0) {
      for (let i = 0; i < bpts.length; i++) {
        const c = bpts[i];
        if (!(c.dep > 0)) continue;
        const p = c.p;
        const disp = Math.max(p._vol * TUNING.BUOY_FILL * TUNING.WATER_RHO, TUNING.BUOY_MIN * p.mass) * c.share;
        const sub = c.dep >= 2 * c.rho ? 1 : c.dep / (2 * c.rho);
        const B = disp * gLoc * sub;
        const vv = Math.sqrt(c.vx * c.vx + c.vy * c.vy + c.vz * c.vz);
        const kd = (p.mass * c.share + 0.25 * disp) * sub * (TUNING.WATER_DRAG + TUNING.WATER_QDRAG * vv);
        const px = B * upx - kd * c.vx, py = B * upy - kd * c.vy, pz = B * upz - kd * c.vz;
        fx += px; fy += py; fz += pz;
        tx += c.ry * pz - c.rz * py; ty += c.rz * px - c.rx * pz; tz += c.rx * py - c.ry * px;
        if (SW) { const k = c.p._si * 6; SW[k] += px; SW[k + 1] += py; SW[k + 2] += pz; SW[k + 3] += c.ry * pz - c.rz * py; SW[k + 4] += c.rz * px - c.rx * pz; SW[k + 5] += c.rx * py - c.ry * px; }
        floating = true;
        support += B;
      }
    }
    // --- wheels: suspension, grip, drive, brakes, steering
    let onWheels = 0;
    if (nWdown) {
      const gScale = wheelGravityScale(gLoc);
      // The springs are sized for the weight they carry here: the same static sag (g / W²) on every world. With
      // Verda's spring rate a rover on a small moon sits on rigid legs, and the first ripple throws it into the air.
      const kStop = m * TUNING.WHEEL_W * TUNING.WHEEL_W / nWdown, cStop = 2 * m * TUNING.WHEEL_W / nWdown * (1 - Math.sqrt(gScale));
      const Ww = TUNING.WHEEL_W * Math.sqrt(gScale), kW = m * Ww * Ww / nWdown, cW = 2 * TUNING.WHEEL_ZETA * Ww * m / nWdown, mW = m / nWdown;
      const ctrl = this.ctrl;
      const drive = this._driven > 0 ? this.driveInput() : 0;
      const steerIn = clamp(ctrl.steer ? ctrl.steer : (ctrl.yaw || 0), -1, 1);
      const brake = ctrl.brake ? 1 : 0;
      const hasEC = this._driven > 0 && drive !== 0 ? this._total('elec') > 0 : false;
      let ecUse = 0;
      // anti-wheelie: as the axle that leads the push comes off the ground (hard acceleration, a steep climb) the
      // motors back off, so the rover neither stands on its tail nor goes over backwards on a slope
      // (a push forward lifts the front axle, a push backward - reverse, or braking - lifts the rear one)
      let cutFwd = 1, cutBack = 1;
      if (this._driven > 0) {
        let fore = 0, aft = 0;
        for (let i = 0; i < wheels.length; i++) { const p = wheels[i]; if (!p.deployed || !(p._loadP > 0)) continue; const y = p._wy - com.y; if (y > 0.05) fore += p._loadP; else if (y < -0.05) aft += p._loadP; }
        const tot = fore + aft;
        if (tot > 0) { cutFwd = clamp((fore / tot - 0.08) / 0.17, 0, 1); cutBack = clamp((aft / tot - 0.08) / 0.17, 0, 1); }
      }
      const lead = drive > 0 ? cutFwd : cutBack;
      for (let i = 0; i < wheels.length; i++) {
        const p = wheels[i];
        if (!p.deployed) continue;
        const wd = p.def.wheel;
        const rx = p._wx - com.x, ry = p._wy - com.y, rz = p._wz - com.z;
        const vx = ux + (w.y * rz - w.z * ry), vy = uy + (w.z * rx - w.x * rz), vz = uz + (w.x * ry - w.y * rx);
        // steering: front wheels turn into the corner, rear ones against it
        let ang = 0;
        if (wd.steer && steerIn) {
          ang = steerIn * TUNING.WHEEL_STEER / (1 + (speed / TUNING.WHEEL_STEER_SPEED) * (speed / TUNING.WHEEL_STEER_SPEED));
          // … and never more than the tyres can follow: a wheel `ry` from the centre of mass turned by `ang` asks for a
          // turn of radius ry / tan(ang), a sideways acceleration of v² tan(ang) / ry. Keep that to about half of what
          // the tyres grip with (round 3: the lock above still asked for 5 g at a rover's top speed; held, the D key
          // spun it through 200° in four seconds, sliding).
          const lock = Math.atan(Math.max(Math.abs(ry), 0.3) * TUNING.WHEEL_STEER_GRIP * TUNING.WHEEL_MU * gLoc / Math.max(speed * speed, 1));
          if (ang > lock) ang = lock; else if (ang < -lock) ang = -lock;
          if (ry < -0.05) ang = -ang; else if (ry <= 0.05) ang = 0;
        }
        p._steer = ang;
        if (!(p._hp < 0)) { p._spin *= 0.995; continue; }
        // what this wheel stands on: the ground, or a boulder's face (wk: how much of its grip and drive it has
        // there, none on a face too steep for a tyre to climb; steep: the rock stops it as it stops a hull)
        let wnx = nx, wny = ny, wnz = nz, wk = 1, steep = false, wup = 1;
        if (p._rk) { wnx = p._rx; wny = p._ry; wnz = p._rz; wup = p._rc > 0 ? p._rc : 0; wk = clamp((p._rc - 0.3) / 0.4, 0, 1); steep = p._rc < 0.7; }
        const vn = vx * wnx + vy * wny + vz * wnz;
        const comp = -p._hp;
        let N = steep ? (kN * (comp > 0.04 ? 0.04 : comp) - cN * (vn > 0 ? TUNING.GROUND_REBOUND : 1) * vn) / nWdown : kW * comp - cW * vn;
        // the bump stop is rubber, not spring: as hard on a small moon as at home, so that a soft-sprung rover coming
        // down off a ripple is caught by it and not by the hub striking the ground
        if (!steep && comp > p._travel) { N += 6 * kStop * (comp - p._travel); if (vn < 0) N -= cStop * vn; }
        if (!(N > 0)) { p._spin *= 0.995; continue; }
        const cap = 40 * m * gLoc + kW * 0.3;
        if (N > cap) N = cap;
        onWheels++;
        support += N * wup;
        p._load = N * wup;
        // rolling direction in the ground plane
        let dx = Math.sin(ang), dy = Math.cos(ang), dz = 0;
        const dn = dx * wnx + dy * wny;
        dx -= dn * wnx; dy -= dn * wny; dz -= dn * wnz;
        const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        dx /= dl; dy /= dl; dz /= dl;
        const lx = wny * dz - wnz * dy, ly = wnz * dx - wnx * dz, lz = wnx * dy - wny * dx;      // lateral = n × forward
        const vLong = vx * dx + vy * dy + vz * dz, vLat = vx * lx + vy * ly + vz * lz;
        p._spin = vLong / (wd.radius || 0.3);
        const grip = TUNING.WHEEL_MU * N;
        let Flat = -TUNING.WHEEL_SIDE_RATE * mW * vLat;
        if (Flat > grip) { Flat = grip; slipping = slipping || Math.abs(vLat) > 0.3; } else if (Flat < -grip) { Flat = -grip; slipping = slipping || Math.abs(vLat) > 0.3; }
        let Flong = 0;
        if (wd.drive > 0 && drive !== 0 && hasEC) {
          const vmax = (wd.maxSpeed || 20) * Math.pow(gScale, 0.75);     // the governor: see wheelGravityScale
          const along = vLong * Math.sign(drive);
          let f = along <= 0 ? 1 : 1 - (along / vmax) * (along / vmax);
          if (f < 0) f = Math.max(-1, f) * (gScale < 1 ? 1 : 0);      // past the governed speed (downhill) the motors hold it back; at home they freewheel as before
          const push = Math.min(wd.drive * 1000, TUNING.WHEEL_DRIVE_MU * N) * lead;
          Flong += drive * push * f;
          // a motor held back by traction control draws in proportion (never less than a fifth: electronics, losses)
          ecUse += (wd.elecUse || 0) * Math.abs(drive) * Math.max(0.2, push / (wd.drive * 1000));
        }
        // brakes (and a parking hold for powered wheels left alone), then rolling resistance
        // brakes bite at well under the tyre's grip: a short, tall rover (or a nose-wheel aeroplane) braked at
        // the limit of adhesion goes over its front wheels
        const bmax = brake ? Math.min((wd.brake || 0) * 1000, TUNING.WHEEL_BRAKE_MU * N) : 0;
        if (bmax > 0) Flong -= clamp(TUNING.WHEEL_BRAKE_RATE * mW * vLong, -bmax, bmax) * (vLong > 0 ? cutBack : cutFwd);
        const roll = TUNING.WHEEL_ROLL * N;
        Flong -= clamp(2.5 * mW * vLong, -roll, roll);
        // motor and brake together stay inside what one of them may do: a rover braking hard with its motors in
        // reverse as well went over its front wheels
        const lim = Math.min(grip, Math.max(TUNING.WHEEL_BRAKE_MU, TUNING.WHEEL_DRIVE_MU) * N + roll);
        if (Flong > lim) Flong = lim; else if (Flong < -lim) Flong = -lim;
        if (wk < 1) { Flong *= wk; Flat *= wk; }
        const px = N * wnx + Flong * dx + Flat * lx, py = N * wny + Flong * dy + Flat * ly, pz = N * wnz + Flong * dz + Flat * lz;
        fx += px; fy += py; fz += pz;
        tx += ry * pz - rz * py; ty += rz * px - rx * pz; tz += rx * py - ry * px;
        if (SW) { const k = p._si * 6; SW[k] += px; SW[k + 1] += py; SW[k + 2] += pz; SW[k + 3] += ry * pz - rz * py; SW[k + 4] += rz * px - rx * pz; SW[k + 5] += rx * py - ry * px; }
      }
      if (ecUse > 0) this._drain('elec', ecUse * dt);
    }
    this._cfx = fx; this._cfy = fy; this._cfz = fz; this._ctx = tx; this._cty = ty; this._ctz = tz;
    this.grounded = touching;
    this.groundContacts = nPen + nW + nLt + nSide;
    this.wheelsOnGround = onWheels;
    this._onWheels = onWheels >= 2 && onWheels >= nPen;
    this._slipping = slipping;
    this._floating = floating && nPen === 0 && nW === 0;
    this._supported = support > 0.5 * m * gLoc;
    // A craft stands only on a footprint with some width. On a single line of contact (two feet of four, the other
    // two in the air) it is balanced on a knife edge, however still it is: `_stance` is the smaller spread of the
    // loaded points (m), `_rockAxis` the line they lie on (craft frame). See the pinning rule in _stepFlight.
    if (sN >= 2) {
      const a = sUU / sN - (sU / sN) * (sU / sN), b = sUV / sN - (sU / sN) * (sV / sN), d = sVV / sN - (sV / sN) * (sV / sN);
      const h = Math.sqrt((a - d) * (a - d) / 4 + b * b), lo = (a + d) / 2 - h, hi = (a + d) / 2 + h;
      this._stance = Math.sqrt(Math.max(0, lo));
      // direction of the larger spread
      let eu = b, ev2 = hi - a;
      if (Math.abs(eu) + Math.abs(ev2) < 1e-12) { eu = hi - d; ev2 = b; }
      if (Math.abs(eu) + Math.abs(ev2) < 1e-12) { eu = 1; ev2 = 0; }
      const el = Math.hypot(eu, ev2);
      eu /= el; ev2 /= el;
      (this._rockAxis || (this._rockAxis = new Vector3())).set(eu * t1x + ev2 * t2x, eu * t1y + ev2 * t2y, eu * t1z + ev2 * t2z);
    } else { this._stance = 0; if (this._rockAxis) this._rockAxis.set(0, 0, 0); }
    if (touching) { this._groundT += dt; this._airT = 0; } else { this._groundT = 0; this._sleepT = 0; }
    return false;
  }

  /** Freeze a resting vessel onto the surface where it is (it becomes `landed`; `splashed` when afloat). */
  _pin(ut) {
    const body = this.body;
    const R = this.pos.length();
    const dir = new Vector3();
    body.inertialToSurfaceDir(_a.copy(this.pos).multiplyScalar(1 / R), ut, dir);
    _qa.setFromAxisAngle(Y_AXIS, -body.rotationAngle(ut));
    const qRel = _qa.clone().multiply(this.q).normalize();
    const g = this._gnd;
    this.landed = true; this.splashed = !!this._floating;
    this.surface = { dir, qRel, h: R - body.radius, qTarget: null, fixed: true, vehicle: !!this._onWheels, slope: g ? g.slope : 0 };
    this.w.set(0, 0, 0);
    this.grounded = false; this._sleepT = 0; this._wake = false; this._nearGround = false;
    for (const p of this._chutes) if (p.deployed === 'drogue' || p.deployed === 'semi' || p.deployed === 'full') { p.deployed = 'cut'; p.deployT = 0; }
    this.gForce = body.gm / (R * R) / G0;
    this.syncLanded(ut);
  }
  /** Pin the vessel where it is right now if it is touching the ground (used before unloading it). */
  pinToGround(ut) {
    if (this.landed || this.dead) return this.landed;
    if (!this.grounded && !(this._groundT > 0)) return false;
    this._pin(ut);
    return true;
  }
  /** Let a pinned vessel move again (it stays on the ground until something pushes it). */
  _unpin(ut) {
    if (!this.landed) return;
    this.syncLanded(ut);
    this.landed = false; this.splashed = false; this.surface = null;
    this.sasTarget = null;
    this._wake = false; this._sleepT = 0; this._touched = true; this._airT = 0; this._nearGround = true;
    this.grounded = true; this._groundT = TUNING.GROUND_SIT_TIME + 0.01;
    this._gnd = null;
    this._stamp++;
  }
  /** Wake a landed vessel (after a change the pinned pose cannot represent: gear toggled, part lost, …). */
  wake() { if (this.landed && this.type !== 'eva') this._wake = true; }

  /** Lowest point of the vessel along `upLocal` (unit, local frame), relative to the CoM: {h, part}. */
  _lowest(upLocal) {
    const com = this.com, ux = upLocal.x, uy = upLocal.y, uz = upLocal.z;
    const s = Math.sqrt(Math.max(0, 1 - uy * uy));
    let h = Infinity, part = null;
    for (const c of this._cp) {
      const v = (c.x - com.x) * ux + (c.y - com.y) * uy + (c.z - com.z) * uz - c.r * s;
      if (v < h) { h = v; part = c.p; }
    }
    return { h, part };
  }

  _groundContact(ut, ev) {
    const body = this.body, pos = this.pos, vel = this.vel;
    const R = pos.length();
    _up.copy(pos).multiplyScalar(1 / R);
    _qi.copy(this.q).invert();
    _ul.copy(_up).applyQuaternion(_qi);
    const low = this._lowest(_ul);
    body.inertialToSurfaceDir(_up, ut, _b);
    const gh = surfaceAt(body, _b);
    const hmin = R - body.radius + low.h - gh;
    if (hmin > 0) return;
    const wy = TAU / body.rotPeriod;
    _a.set(vel.x - wy * pos.z, vel.y, vel.z + wy * pos.x);
    const vs = _a.dot(_up);
    if (vs > 0.2) return;   // climbing away
    const speed = _a.length();
    if (body.gas) { this.destroyParts([...this.parts.keys()], ev, 'crushed'); return; }
    const water = waterAt(body, _b);
    const wt = water ? TUNING.WATER_TOL : 1;
    // parts touching the ground
    const com = this.com, sn = Math.sqrt(Math.max(0, 1 - _ul.y * _ul.y));
    const touching = new Set();
    for (const c of this._cp) {
      const v = (c.x - com.x) * _ul.x + (c.y - com.y) * _ul.y + (c.z - com.z) * _ul.z - c.r * sn;
      if (v <= low.h + 0.03) touching.add(c.p);
    }
    let ids = [], absorb = 0;
    if (speed > low.part.def.tolerance * wt * TUNING.CRASH_ALL) { ids = [...this.parts.keys()]; }
    else for (const p of touching) if (speed > p.def.tolerance * wt) { ids.push(p.id); absorb = Math.max(absorb, p.def.tolerance * wt); }
    if (!ids.length) { this._land(ut, water, speed, ev); return; }
    // too fast: the weak contacting parts are destroyed and soak up some of the speed
    const f = Math.max(0, 1 - absorb / speed);
    vel.x -= _a.x * (1 - f); vel.y -= _a.y * (1 - f); vel.z -= _a.z * (1 - f);
    this.destroyParts(ids, ev, 'crash');
  }

  _land(ut, water, speed, ev) {
    const body = this.body;
    const R = this.pos.length();
    const dir = new Vector3();
    body.inertialToSurfaceDir(_a.copy(this.pos).multiplyScalar(1 / R), ut, dir);
    _qa.setFromAxisAngle(Y_AXIS, -body.rotationAngle(ut));
    const qRel = _qa.clone().multiply(this.q).normalize();
    this.landed = true; this.splashed = !!water;
    this.surface = { dir, qRel, h: R - body.radius, qTarget: null };
    // settle: stand upright if the base is wide enough for the tilt, else topple onto the side
    const yb = _b.set(0, 1, 0).applyQuaternion(qRel);
    const cosT = clamp(yb.dot(dir), -1, 1), tilt = Math.acos(cosT);
    const limit = this.type === 'eva' ? 4 : Math.atan2(this._baseR, Math.max(0.05, this._baseH)) * (water ? 1.6 : 1) + 0.12;
    if (tilt <= limit) _c.copy(dir);
    else {
      _c.copy(yb).addScaledVector(dir, -cosT);
      if (_c.lengthSq() < 1e-8) { _c.set(dir.y, dir.z, dir.x); _c.addScaledVector(dir, -_c.dot(dir)); }
      _c.normalize();
    }
    _qb.setFromUnitVectors(yb, _c);
    this.surface.qTarget = _qb.clone().multiply(qRel).normalize();
    this.w.set(0, 0, 0);
    for (const p of this._chutes) if (p.deployed === 'drogue' || p.deployed === 'semi' || p.deployed === 'full') { p.deployed = 'cut'; p.deployT = 0; }
    this.gForce = body.gm / (R * R) / G0;
    this.syncLanded(ut);
    ev.push({ type: water ? 'splashed' : 'landed', vessel: this, speed });
  }

  _stepLanded(dt, ut, ev) {
    const body = this.body, s = this.surface;
    const R = body.radius + s.h;
    this._envAlt = s.h; this._envMach = 0;
    const thrust = this._systems(dt, body.pressureAtm(s.h), ev);
    this.actuation.set(0, 0, 0);
    if (s.qTarget) {
      s.qRel.rotateTowards(s.qTarget, 1.2 * dt);
      if (s.qRel.angleTo(s.qTarget) < 1e-4) { s.qRel.copy(s.qTarget); s.qTarget = null; }
    }
    const c = this.ctrl;
    if (this.type === 'eva') {
      if (this.ladder) return;                       // holding a ladder: the World moves the Pip (see World._ladderStep)
      if (c.yaw) { _qa.setFromAxisAngle(s.dir, -clamp(c.yaw, -1, 1) * 2.0 * dt); s.qRel.premultiply(_qa).normalize(); }
      if (c.tx || c.tz) {
        // A Pip walks the way it faces. The command (tx, tz) is a direction in the Pip's own frame: the Pip turns toward
        // it (EVA_TURN rad/s) and only steps out once it is nearly facing that way, so it never walks sideways or
        // backwards. The command is re-expressed in the turned frame, so a held command keeps its direction over the
        // ground and ends up as "straight ahead" (tx = 0, tz > 0).
        let tx = clamp(c.tx, -1, 1), tz = clamp(c.tz, -1, 1);
        const m = Math.min(1, Math.hypot(tx, tz));
        const ang = Math.atan2(tx, tz);
        const turn = clamp(ang, -TUNING.EVA_TURN * dt, TUNING.EVA_TURN * dt);
        const rem = ang - turn;
        if (turn) {
          _qa.setFromAxisAngle(s.dir, turn); s.qRel.premultiply(_qa).normalize();
          tx = c.tx = m * Math.sin(rem); tz = c.tz = m * Math.cos(rem);
        }
        const pace = clamp((Math.cos(rem) - 0.5) * 2, 0, 1);
        if (pace > 0) {
          _a.set(tx, 0, tz).applyQuaternion(s.qRel);
          _a.addScaledVector(s.dir, -_a.dot(s.dir));
          _b.copy(s.dir).addScaledVector(_a, pace * TUNING.EVA_WALK * dt / R).normalize();
          // a boulder is in the way of a Pip as of anything else: no step is taken into one at knee height (a
          // Pip that finds itself in one, having come down on it, may always walk out)
          let blocked = false;
          if (BOULDERS.solid) {
            const rk = body.radius + surfaceAt(body, _b) + 0.35;
            const hit = boulderAt(body, _b.x * rk, _b.y * rk, _b.z * rk, 0.2, _bh);
            if (hit) {
              const r0 = body.radius + surfaceAt(body, s.dir) + 0.35, dNew = hit.d;
              boulderProbe(hit.b, s.dir.x * r0, s.dir.y * r0, s.dir.z * r0, 0.2, _bp);
              blocked = !(dNew > _bp.d);
            }
          }
          if (!blocked) {
            _qa.setFromUnitVectors(s.dir, _b);
            s.qRel.premultiply(_qa).normalize();
            s.dir.copy(_b);
            s.gh = undefined;
          }
        }
      }
      if (c.ty > 0.5) {
        this._release(ut, ev);
        _a.copy(this.pos).normalize();
        this.vel.addScaledVector(_a, TUNING.EVA_JUMP);
        this.pos.addScaledVector(_a, 0.02);
        return;
      }
      return;
    }
    _qi.copy(s.qRel).invert();
    _ul.copy(s.dir).applyQuaternion(_qi);
    const g = body.gm / (R * R);
    const lift = thrust * _ul.y;
    if (thrust > 0 && lift > this.mass * g) { this._release(ut, ev); return; }
    if (s.held) return;      // hanging in the tower's arms: nothing but its own engines moves it
    // sideways thrust that beats friction makes it slide; a vehicle rolls as soon as it is asked to
    let wake = this._wantsAwake(thrust, s);
    if (!wake && thrust > 0) {
      const side = thrust * Math.sqrt(Math.max(0, 1 - _ul.y * _ul.y));
      if (lift > this.mass * g || side > TUNING.GROUND_MU * Math.max(0, this.mass * g - lift)) wake = true;
    }
    if (wake) this._unpin(ut);
  }

  _release(ut, ev) {
    this.syncLanded(ut);
    this.landed = false; this.splashed = false; this.surface = null;
    this.sasTarget = null;
    this._stamp++;
    this._touched = true; this._airT = 0; this._gnd = null; this._sleepT = 0; this._wake = false;
    if (!this.launched) {
      this.launched = true; this.launchUt = ut;
      ev.push({ type: 'liftoff', vessel: this });
    }
  }

  /** Recompute pos / vel / q of a landed vessel from its surface anchor. */
  syncLanded(ut) {
    const s = this.surface, body = this.body;
    if (!s) return;
    if (!s.fixed) {
      // kinematic placement: the lowest point of the vessel rests on the terrain (on the sea surface over water)
      _qi.copy(s.qRel).invert();
      _ul.copy(s.dir).applyQuaternion(_qi);
      if (s.gh === undefined || s.gb !== body) { s.gh = surfaceAt(body, s.dir); s.gb = body; }
      s.h = s.gh - this._lowest(_ul).h;
      if (!(s.h > -1e6 && s.h < 1e6)) s.h = 0;
    }
    body.surfaceDirToInertial(s.dir, ut, this.pos).multiplyScalar(body.radius + s.h);
    const wy = TAU / body.rotPeriod;
    this.vel.set(wy * this.pos.z, 0, -wy * this.pos.x);
    _qa.setFromAxisAngle(Y_AXIS, body.rotationAngle(ut));
    this.q.copy(_qa).multiply(s.qRel).normalize();
    this.w.set(0, 0, 0);
    this._stamp++;
  }

  // ------------------------------------------------------------------ telemetry
  /** Refresh derived fields. Returns the previous situation if it changed, else null. */
  updateTelemetry(ut) {
    if (Number.isFinite(ut)) this._ut = ut;
    if (this.dead) return null;
    const body = this.body, pos = this.pos, vel = this.vel;
    if (this.landed) this.syncLanded(ut);
    const R = pos.length();
    const wy = TAU / body.rotPeriod;
    const sv = this.surfaceVel.set(vel.x - wy * pos.z, vel.y, vel.z + wy * pos.x);
    this.altitude = R - body.radius;
    this.airspeed = sv.length();
    this.orbitalSpeed = vel.length();
    this.verticalSpeed = this.landed ? 0 : sv.dot(pos) / R;
    this.horizontalSpeed = Math.sqrt(Math.max(0, this.airspeed * this.airspeed - this.verticalSpeed * this.verticalSpeed));
    const rho = body.density(this.altitude);
    this.dynamicPressure = 0.5 * rho * this.airspeed * this.airspeed;
    this.mach = this.airspeed / body.soundSpeed(this.altitude);
    this.groundSpeed = this.landed ? 0 : this.horizontalSpeed;
    // height of the terrain under the vessel (the sea surface over water)
    let gh = 0;
    if (typeof body.terrainHeight === 'function' && this.altitude < 60000 && !this.onRails) {
      gh = terrainAtPos(body, pos, ut);
    }
    this.groundHeight = gh;
    if (this.landed) { this.radarAlt = 0; this.gForce = body.gm / (R * R) / G0; }
    else if (this.altitude - gh < this._bound + 2000) {
      _up.copy(pos).multiplyScalar(1 / R);
      _qi.copy(this.q).invert();
      this.radarAlt = this.altitude - gh + this._lowest(_up.applyQuaternion(_qi)).h;
    } else this.radarAlt = this.altitude - gh - this._baseH;
    if (this.onRails) { this.gForce = 0; this.thrust = 0; }
    // apsides
    const gm = body.gm;
    const energy = 0.5 * vel.lengthSq() - gm / R;
    const h2 = _a.crossVectors(pos, vel).lengthSq();
    const ecc = Math.sqrt(Math.max(0, 1 + 2 * energy * h2 / (gm * gm)));
    const rp = h2 / gm / (1 + ecc);
    let ra = Infinity, period = Infinity;
    if (energy < 0) { const a = -gm / (2 * energy); ra = a * (1 + ecc); period = TAU * Math.sqrt(a * a * a / gm); }
    this.periapsis = rp - body.radius;
    this.apoapsis = ra - body.radius;
    this.period = period;
    // situation
    let sit;
    const onGround = !this.landed && this.grounded && this._groundT > TUNING.GROUND_SIT_TIME;
    if (this.splashed || (onGround && this._floating)) sit = 'splashed';
    else if (this.landed || onGround) sit = this.launched ? 'landed' : 'prelaunch';
    else if (body.atmo && this.altitude < body.atmo.height) sit = 'flying';
    else {
      const floor = body.atmo ? body.atmo.height : 5000;
      if (energy >= 0 || ra > body.soi) sit = 'escape';
      else if (this.periapsis > floor) sit = 'orbit';
      else sit = 'suborbital';
    }
    const from = this.situation;
    this.situation = sit;
    this.updateResources();
    return from !== sit ? from : null;
  }

  /** Remaining vacuum delta-v, simulating the staging sequence like Craft.stats(). Sets deltaV and stageDeltaV. */
  estimateDeltaV() {
    const parts = this.parts;
    let alive = new Set(parts.keys());
    const fuel = new Map(), solid = new Map(), xen = new Map(), ignited = new Set();
    // jet fuel and oxidiser per part, and the pooled feeds that burn them ('P' + section key → { sec, prop })
    const liq = { jet: new Map(), ox: new Map() }, pools = new Map();
    let mass = 0;
    for (const p of this._list) {
      mass += p.mass || (p.def.mass * 1000);
      if (p.res.fuel) fuel.set(p.id, p.res.fuel);
      if (p.res.jet) liq.jet.set(p.id, p.res.jet);
      if (p.res.ox) liq.ox.set(p.id, p.res.ox);
      if (p.res.lox && p.res.ch4) { const mx = propIn(p.res, 'methalox'); if (mx > 0) fuel.set(p.id + 0.5, mx); }   // key id + ½: the two liquids as one
      if (p.res.xenon) xen.set(-p.id, p.res.xenon);
      if (p.res.solid) solid.set(p.id, p.res.solid);
      if (p.ignited) ignited.add(p.id);
    }
    const partMass = id => { const p = parts.get(id); const mx = fuel.get(id + 0.5); return p.mass - (p.res.fuel || 0) - (p.res.solid || 0) - (p.res.xenon || 0) - (p.res.jet || 0) - (p.res.ox || 0) + (fuel.get(id) || 0) + (solid.get(id) || 0) + (xen.get(-id) || 0) + (liq.jet.get(id) || 0) + (liq.ox.get(id) || 0) + (mx !== undefined ? mx - propIn(p.res, 'methalox') : 0); };
    const poolAvail = key => { const { sec, prop } = pools.get(key), mix = PROP_MIX[prop]; let a = Infinity; for (const k in mix) { let sum = 0; for (const id of sec) sum += liq[k].get(id) || 0; a = Math.min(a, sum / mix[k]); } return a > 1e-9 ? a : 0; };
    const poolTake = (key, kg) => { const { sec, prop } = pools.get(key), mix = PROP_MIX[prop]; for (const k in mix) { let sum = 0; for (const id of sec) sum += liq[k].get(id) || 0; if (!(sum > 0)) continue; const f = Math.min(1, kg * mix[k] / sum); for (const id of sec) { const v = liq[k].get(id); if (v) liq[k].set(id, v * (1 - f) < 1e-6 ? 0 : v * (1 - f)); } } };
    const comp = (start, blocked, within) => {
      const seen = new Set();
      if (!within.has(start) || blocked.has(start)) return seen;
      seen.add(start);
      const queue = [start];
      for (let i = 0; i < queue.length; i++) for (const id of parts.get(queue[i]).links) {
        if (seen.has(id) || blocked.has(id) || !within.has(id)) continue;
        seen.add(id); queue.push(id);
      }
      return seen;
    };
    const after = (set, stage) => {
      const cut = new Set();
      for (const id of stage) if (set.has(id) && parts.get(id).def.decoupler) cut.add(id);
      return cut.size ? comp(this.controlId, cut, set) : set;
    };
    const none = new Set();
    const burning = () => {
      const list = [];
      for (const e of this._engines) {
        const p = e.part;
        if (!ignited.has(p.id) || !alive.has(p.id)) continue;
        // a dual-cycle engine counts as the rocket it becomes, whatever mode it is in now
        const rm = rocketMode(p.def), mode = rm >= 0 ? rm : p.mode, prop = engineProp(p.def, mode);
        const en = engineNow(p.def, mode), mdot = en.thrust * 1000 / (en.ispVac * G0);
        if (en.type === 'jet') continue;      // air-breathers do not count towards vacuum delta-v
        if (en.type === 'solid') { if ((solid.get(p.id) || 0) > 1e-9) list.push({ id: p.id, F: en.thrust * 1000, mdot, tanks: null }); }
        else {
          const sec = comp(p.id, decs, alive);
          const tanks = [];
          // tank keys: +id for fuel, −id for xenon (both live in the `fuel` bookkeeping below)
          if (POOLED_MIX.has(prop)) { const key = 'P' + Math.min(...sec) + prop; pools.set(key, { sec, prop }); if (poolAvail(key) > 1e-9) tanks.push(key); }
          else if (prop === 'xenon') { for (const id of sec) if ((xen.get(-id) || 0) > 1e-9) tanks.push(-id); }
          else if (prop === 'methalox') { for (const id of sec) if ((fuel.get(id + 0.5) || 0) > 1e-9) tanks.push(id + 0.5); }
          else for (const id of sec) if ((fuel.get(id) || 0) > 1e-9) tanks.push(id);
          if (tanks.length) list.push({ id: p.id, F: en.thrust * 1000, mdot, tanks });
        }
      }
      return list;
    };
    const decs = new Set();
    for (const p of this._list) if (p.def.decoupler) decs.add(p.id);
    void none;
    let total = 0, first = null;
    const info = [];
    for (let si = this.stageIndex - 1; si < this.stages.length; si++) {
      if (si >= this.stageIndex) {
        const stage = this.stages[si];
        const next = after(alive, stage);
        if (next !== alive) { alive = next; mass = 0; for (const id of alive) mass += partMass(id); }
        for (const id of stage) if (alive.has(id) && parts.get(id).def.engine) ignited.add(id);
      }
      const nextStage = this.stages[si + 1];
      const survivors = nextStage ? after(alive, nextStage) : alive;
      let dv = 0, time = 0, F0 = 0, mdot0 = 0;
      const m0 = mass;
      for (let guard = 0; guard < 200; guard++) {
        const eng = burning();
        if (!eng.length) break;
        if (guard === 0) for (const e of eng) { F0 += e.F; mdot0 += e.mdot; }
        let everDoomed = false;
        for (const id of ignited) if (alive.has(id) && !survivors.has(id)) { everDoomed = true; break; }
        if (everDoomed && !eng.some(e => !survivors.has(e.id))) break;
        const drain = new Map();
        let F = 0, mdot = 0, dt = Infinity;
        for (const e of eng) {
          F += e.F; mdot += e.mdot;
          if (!e.tanks) dt = Math.min(dt, solid.get(e.id) / e.mdot);
          else for (const t of e.tanks) drain.set(t, (drain.get(t) || 0) + e.mdot / e.tanks.length);
        }
        for (const [id, rate] of drain) dt = Math.min(dt, (typeof id === 'string' ? poolAvail(id) : (id < 0 ? xen : fuel).get(id)) / rate);
        for (const [id, rate] of drain) {
          if (typeof id === 'string') { poolTake(id, rate * dt); continue; }
          const st = id < 0 ? xen : fuel; const left = st.get(id) - rate * dt; st.set(id, left < 1e-6 ? 0 : left);
        }
        for (const e of eng) if (!e.tanks) { const left = solid.get(e.id) - e.mdot * dt; solid.set(e.id, left < 1e-6 ? 0 : left); }
        const m1 = mass - mdot * dt;
        if (!(m1 > 0)) break;
        dv += F / mdot * Math.log(mass / m1);
        time += dt;
        mass = m1;
      }
      if (first === null) first = dv;
      total += dv;
      info.push({ stage: si, dv, thrust: F0, ve: mdot0 > 0 ? F0 / mdot0 : 0, startMass: m0, burnTime: time });
    }
    this.deltaV = total; this.stageDeltaV = first || 0;
    this.stageInfo = info;   // [{stage (index, stageIndex−1 = burning now), dv, thrust, ve, startMass, burnTime}]
    return total;
  }

  // ------------------------------------------------------------------ persistence
  toJSON() {
    const parts = [];
    for (const p of this.parts.values()) {
      parts.push({
        id: p.id, type: p.type, pos: j3(p.pos), rot: p.rot, links: p.links.slice(), res: { ...p.res },
        ignited: p.ignited, flameout: p.flameout, mode: p.mode || undefined, trim: p.trim || undefined, deployed: p.deployed, deployT: p.deployT, comp: p._comp > 0.001 ? +p._comp.toFixed(4) : undefined, temp: p.temp,
        crew: p.crew.slice(), sym: p.sym,
        flip: p.flip || undefined, pitch: p.pitch || undefined, roll: p.roll || undefined, dockedTo: p.dockedTo ?? undefined, dockName: p.dockName, dockType: p.dockType,
        truss: p.truss && p.truss.length ? p.truss.map(t => ({ ...t })) : undefined,
        dockReady: p.dockReady === false ? false : undefined,
      });
    }
    const s = this.surface;
    return {
      id: this.id, name: this.name, type: this.type, parts, stages: this.stages.map(x => x.slice()), stageIndex: this.stageIndex,
      controlId: this.controlId, body: this.body.id, pos: j3(this.pos), vel: j3(this.vel), q: this.q.toArray(), w: j3(this.w),
      com: j3(this.com),
      landed: this.landed, splashed: this.splashed,
      surface: s ? { dir: j3(s.dir), qRel: s.qRel.toArray(), h: s.h, qTarget: s.qTarget ? s.qTarget.toArray() : null,
        fixed: s.fixed || undefined, held: s.held || undefined, vehicle: s.vehicle || undefined, slope: s.slope || undefined } : null,
      ground: this.landed ? undefined : { g: this.grounded, t: this._groundT, a: this._airT, s: this._sleepT, c: this._touched, n: !!this._nearGround,
        tc: this._list.filter(p => p._tc).map(p => p.id), wet: this._list.filter(p => p._wet).map(p => p.id) },
      actionGroups: Object.keys(this.actionGroups).length ? cloneGroups(this.actionGroups) : undefined,
      ladder: this.ladder ? { ...this.ladder } : undefined, launchSite: this.launchSite || undefined, stranded: this.stranded || undefined,
      released: this.released || undefined, program: this.program || undefined,
      ringDue: this.ringDue ? { ...this.ringDue } : undefined,
      hotDue: this.hotDue ? { ...this.hotDue } : undefined,
      onRails: this.onRails, orbit: this.onRails && this.orbit ? this.orbit.toJSON() : null,
      ctrl: { ...this.ctrl }, sasTarget: this.sasTarget ? this.sasTarget.toArray() : null, sasDir: j3(this.sasDir), bank: this.bank || undefined,
      sasCoast: this._sasCoast, targetId: this.targetId,
      nodes: this.nodes.map(n => ({ t: n.t, dv: { ...n.dv }, rem: n.rem ? { ...n.rem } : undefined, remFor: n.rem && n.remFor ? { ...n.remFor } : undefined })),
      science: this.science.map(r => ({ ...r })), launched: this.launched, launchUt: this.launchUt,
      situation: this.situation, sunlit: this.sunlit, hot: this._hot,
      heatRec: this.peakTempRatio > 0 ? [Math.round(this.peakHeatFlux), +this.peakTempRatio.toFixed(4), Math.round(this.heatLoad), +this.ablated.toFixed(2)] : undefined,
      role: this.role || undefined,   // player-chosen map / tracking-station type (see js/ui/map/glyphs.js)
    };
  }

  static fromJSON(o) {
    if (typeof o === 'string') o = JSON.parse(o);
    const v = new Vessel();
    v.id = o.id; v.name = o.name; v.type = o.type || 'ship';
    for (const j of o.parts) {
      const p = makePart(j.id, currentPartId(j.type), j.pos, j.rot, j.sym);
      p.links = j.links.slice(); p.res = { ...j.res };
      p.ignited = !!j.ignited; p.flameout = !!j.flameout; p.mode = j.mode | 0; p.trim = !!j.trim; p.deployed = j.deployed; p.deployT = j.deployT || 0; if (j.comp > 0) p._comp = j.comp;
      p.temp = j.temp ?? TUNING.AMBIENT_T; p.crew = (j.crew || []).slice();
      p.flip = !!j.flip; p.pitch = +j.pitch || 0; p.roll = +j.roll || 0; p.dockedTo = j.dockedTo ?? null;
      if (j.dockName !== undefined) p.dockName = j.dockName;
      if (j.dockType !== undefined) p.dockType = j.dockType;
      if (j.dockReady === false) p.dockReady = false;
      if (Array.isArray(j.truss)) { const tr = j.truss.filter(t => t && t.h > 0 && t.r0 > 0 && t.r1 > 0).map(t => ({ side: t.side < 0 ? -1 : 1, h: +t.h, r0: +t.r0, r1: +t.r1, mass: +t.mass || 0 })); if (tr.length) p.truss = tr; }
      v.parts.set(p.id, p);
    }
    v.stages = o.stages.map(s => s.slice()); v.stageIndex = o.stageIndex || 0;
    v.controlId = o.controlId;
    v.body = SYSTEM.byId[o.body] || SYSTEM.home;
    v.pos.copy(v3(o.pos)); v.vel.copy(v3(o.vel)); v.q.fromArray(o.q); v.w.copy(v3(o.w));
    v.landed = !!o.landed; v.splashed = !!o.splashed;
    if (o.surface) {
      v.surface = { dir: v3(o.surface.dir), qRel: new Quaternion().fromArray(o.surface.qRel), h: o.surface.h,
        qTarget: o.surface.qTarget ? new Quaternion().fromArray(o.surface.qTarget) : null };
      if (o.surface.fixed) v.surface.fixed = true;
      if (o.surface.held) v.surface.held = String(o.surface.held);
      if (o.surface.vehicle) v.surface.vehicle = true;
      if (o.surface.slope) v.surface.slope = o.surface.slope;
    }
    if (o.ground) {
      const gs = o.ground;
      v.grounded = !!gs.g; v._groundT = gs.t || 0; v._airT = gs.a ?? 99; v._sleepT = gs.s || 0; v._touched = !!gs.c; v._nearGround = !!gs.n;
      for (const id of gs.tc || []) { const p = v.parts.get(id); if (p) p._tc = true; }
      for (const id of gs.wet || []) { const p = v.parts.get(id); if (p) p._wet = true; }
    }
    v.actionGroups = cloneGroups(o.actionGroups);
    if (o.ringDue && o.ringDue.id !== undefined) v.ringDue = { id: o.ringDue.id, t: +o.ringDue.t || 0 };
    if (o.hotDue && o.hotDue.id !== undefined) v.hotDue = { id: o.hotDue.id, t: +o.hotDue.t || 0 };
    v.ladder = o.ladder ? { ...o.ladder } : null; v.launchSite = o.launchSite || null; v.stranded = !!o.stranded;
    v.released = !!o.released; v.program = o.program || null;
    v.ctrl = { ...defaultCtrl(), ...o.ctrl };
    v.sasTarget = o.sasTarget ? new Quaternion().fromArray(o.sasTarget) : null;
    if (o.sasDir) v.sasDir.copy(v3(o.sasDir));
    v.bank = +o.bank || 0;
    v._sasCoast = !!o.sasCoast;
    v.targetId = o.targetId ?? null;
    v.nodes = (o.nodes || []).map(n => { const r = { t: n.t, dv: { ...n.dv } }; if (n.rem) { r.rem = { ...n.rem }; if (n.remFor) r.remFor = { ...n.remFor }; } return r; });
    v.science = (o.science || []).map(r => ({ ...r }));
    v.launched = !!o.launched; v.launchUt = o.launchUt || 0;
    v.situation = o.situation || 'flying';
    v.sunlit = o.sunlit !== false; v._hot = !!o.hot;
    if (Array.isArray(o.heatRec)) { v.peakHeatFlux = +o.heatRec[0] || 0; v.peakTempRatio = +o.heatRec[1] || 0; v.heatLoad = +o.heatRec[2] || 0; v.ablated = +o.heatRec[3] || 0; }
    if (typeof o.role === 'string') v.role = o.role;
    v._rebuild();
    if (o.com) v.com.copy(v3(o.com));
    v._updateMass(false);
    v.onRails = !!o.onRails;
    if (o.orbit) v.orbit = Orbit.fromJSON(o.orbit);
    v.updateResources();
    v.estimateDeltaV();
    return v;
  }
}
