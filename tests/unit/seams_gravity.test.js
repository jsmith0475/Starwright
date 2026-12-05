// The gravity seam (js/core/gravity.js): the vessel's equations of motion take their gravity from the body's gravity
// model. With central gravity, whether by default or set explicitly, every flight is bit-identical; a model that
// perturbs has its acceleration added at each half-kick.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, Quaternion } from '../../js/lib/three.module.min.js';
import { World } from '../../js/core/world.js';
import { Vessel } from '../../js/core/vessel.js';
import { Craft, stockCrafts } from '../../js/core/craft.js';
import { SYSTEM } from '../../js/core/bodies.js';
import { CentralGravity, CENTRAL_GRAVITY, gravityFor } from '../../js/core/gravity.js';

const home = SYSTEM.home;
const homeSystem = home.system;   // the stock system, put back after every swap
const Y = new Vector3(0, 1, 0);
const stock = name => stockCrafts().find(c => c.name === name);

/** Run `fn` with `body.system` set to `system`, putting back whatever was there (or nothing) afterwards. */
function withSystem(body, system, fn) {
  const had = Object.prototype.hasOwnProperty.call(body, 'system'), prev = body.system;
  body.system = system;
  try { return fn(); } finally { if (had) body.system = prev; else delete body.system; }
}

/** Every number a flight leaves behind that the equations of motion touch. */
const snap = v => [v.pos.x, v.pos.y, v.pos.z, v.vel.x, v.vel.y, v.vel.z, v.q.x, v.q.y, v.q.z, v.q.w, v.w.x, v.w.y, v.w.z, v.mass, v.gForce, v.chuteTension || 0];

/** A short powered flight off the pad: launch, burn, then coast for a while. → trace of states. */
function poweredFlight() {
  const w = new World();
  const v = w.launch(stock('Skylark II'), { crew: ['Ada'] });
  const trace = [];
  v.ctrl.throttle = 1; w.stage();
  for (let i = 0; i < 400; i++) { w.step(0.05); if (i % 20 === 0) trace.push(snap(v)); }
  v.ctrl.throttle = 0;
  for (let i = 0; i < 100; i++) { w.step(0.05); if (i % 20 === 0) trace.push(snap(v)); }
  trace.push(snap(v), v.situation, v.dead);
  return trace;
}

/** A capsule under its parachute (the body-frame coupled solver) from 3 km. → trace of states. */
function chuteDescent() {
  const w = new World();
  const c = new Craft('Seam Capsule');
  const [pod] = c.setRoot('pod_acorn');
  c.attachStack('chute', pod.id, 'top');
  c.autoStage();
  const dirBF = SYSTEM.launchSite.dir;
  const up = home.surfaceDirToInertial(dirBF, w.ut).normalize();
  const pos = up.clone().multiplyScalar(home.radius + 3000);
  const wy = 2 * Math.PI / home.rotPeriod;
  const vel = new Vector3(wy * pos.z, 0, -wy * pos.x);
  const q = new Quaternion().setFromAxisAngle(Y, home.rotationAngle(w.ut)).multiply(World.padFrame(dirBF));
  const v = w.spawn(c, { crew: ['Ada'], body: home, pos, vel, q });
  w.stage();
  const trace = [];
  let opened = false;
  for (let i = 0; i < 1600 && !v.landed && !v.dead; i++) {
    w.step(0.05);
    if (v.chuteTension > 0) opened = true;
    if (i % 25 === 0) trace.push(snap(v));
  }
  trace.push(snap(v), v.landed, v.dead);
  return { trace, opened };
}

test('gravity seam: a powered flight with the default model is bit-identical to one with CentralGravity set explicitly', () => {
  assert.equal(gravityFor(home), CENTRAL_GRAVITY, 'this test assumes the stock system uses central gravity');
  const a = poweredFlight();
  const b = withSystem(home, { gravity: new CentralGravity() }, poweredFlight);
  assert.deepEqual(b, a);
  // it went somewhere
  const s = a[a.length - 3];
  assert.ok(Math.hypot(s[0], s[1], s[2]) > home.radius + 1000, 'the rocket climbed');
});

test('gravity seam: a parachute descent (body-frame solver) is bit-identical with CentralGravity set explicitly', () => {
  const a = chuteDescent();
  assert.ok(a.opened, 'the parachute opened and carried load');
  const b = withSystem(home, { gravity: new CentralGravity() }, chuteDescent);
  assert.deepEqual(b.trace, a.trace);
});

/** A model with the central pull plus a constant acceleration `acc` (body's non-rotating frame), logging its calls. */
class ConstantPerturbation extends CentralGravity {
  constructor(acc) { super(); this.kind = 'test'; this.perturbs = true; this.acc = acc; this.calls = []; }
  perturbation(body, pos, t, out = new Vector3()) { this.calls.push(t); return out.copy(this.acc); }
}

test('gravity seam: a perturbing model adds its acceleration to a coasting vessel (≈ a·t)', () => {
  const coast = () => {
    const v = Vessel.fromCraft(stock('Skylark II'), { crew: ['Ada'] });
    v.body = home;
    v.pos.set(home.radius + 300000, 0, 0);
    v.vel.set(0, 0, -Math.sqrt(home.gm / (home.radius + 300000)));
    v.launched = true;
    const ev = [], dt = 0.02, n = 500;
    let t = 0;
    for (let i = 0; i < n; i++) { t += dt; v.simulate(dt, t, ev); }
    return { v, t };
  };
  const ref = coast();
  const acc = new Vector3(2e-3, -1e-3, 5e-4);
  const model = new ConstantPerturbation(acc);
  const per = withSystem(home, { gravity: model }, coast);
  assert.equal(home.system, homeSystem, 'the system was put back');
  const T = ref.t;
  const dv = per.v.vel.clone().sub(ref.v.vel);
  for (const k of ['x', 'y', 'z']) {
    const want = acc[k] * T;
    assert.ok(Math.abs(dv[k] - want) <= 1e-3 * Math.abs(want) + 1e-9, `Δv.${k}: ${dv[k]} vs a·t = ${want}`);
  }
  // two half-kicks a step, at the start (ut - dt) and end (ut) of each step
  assert.equal(model.calls.length, 2 * 500);
  assert.ok(Math.abs(model.calls[0] - 0) < 1e-12 && Math.abs(model.calls[1] - 0.02) < 1e-12, `times ${model.calls.slice(0, 2)}`);
  // without the perturbation the paths are those of central gravity
  const plain = withSystem(home, { gravity: new CentralGravity() }, coast);
  assert.deepEqual(snap(plain.v), snap(ref.v));
});
