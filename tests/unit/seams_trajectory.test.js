import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from '../../js/lib/three.module.min.js';
import { World } from '../../js/core/world.js';
import { Craft } from '../../js/core/craft.js';
import { SYSTEM } from '../../js/core/bodies.js';
import { ConicTrajectory, CONIC_TRAJECTORY } from '../../js/core/trajectory_provider.js';

const home = SYSTEM.home, pell = SYSTEM.byId.pell;
const Y = new Vector3(0, 1, 0);

function capsule() {
  const c = new Craft('Test Capsule');
  const [pod] = c.setRoot('pod_acorn');
  c.attachStack('chute', pod.id, 'top');
  c.autoStage();
  return c;
}

/** Wraps the conic provider and counts every call. */
class SpyTrajectory extends ConicTrajectory {
  constructor() { super(); this.calls = { predict: 0, stateAt: 0, crossing: 0 }; }
  predict(v, t0) { this.calls.predict++; return super.predict(v, t0); }
  stateAt(v, t, pos, vel) { this.calls.stateAt++; return super.stateAt(v, t, pos, vel); }
  crossing(v, p) { this.calls.crossing++; return super.crossing(v, p); }
}

/**
 * Two capsules on rails between Verda and Pell, headed into Pell's sphere of influence: the active one is warped
 * into Pell's SOI and out the other side; the second, far from it, rides along as a background vessel. Then both
 * are warped on for two months.
 */
function fly(trajectory) {
  const w = trajectory ? new World({ ut: 5000, trajectory }) : new World({ ut: 5000 });
  const pp = pell.posAt(w.ut), pv = pell.velAt(w.ut);
  const out = pp.clone().normalize();
  const vel = pv.clone().addScaledVector(out, 400).add(new Vector3().crossVectors(Y, out).multiplyScalar(250));
  const far = pp.clone().addScaledVector(out, -(pell.soi + 400000));
  const a = w.spawn(capsule(), { crew: ['Ada'], pos: far, vel });
  const bPos = far.clone().addScaledVector(out, -3e6);
  const b = w.spawn(capsule(), { crew: ['Bo'], pos: bPos, vel: vel.clone(), makeActive: false });
  const soi = [];
  w.on('soi', d => soi.push({ id: d.vessel.id, from: d.from.id, to: d.to.id, ut: w.ut }));
  w.setWarp(8);
  for (let i = 0; i < 20000 && !(soi.filter(e => e.id === a.id).length >= 2); i++) {
    w.step(0.1);
    if (w.warpIndex === 0) w.setWarp(8);
  }
  for (let i = 0; i < 50; i++) w.step(0.1);
  const first = soi.slice();
  // then two months at the top rates: both capsules keep crossing Pell's (and Ost's) SOI, on rails
  w.setWarp(10);
  for (let i = 0; i < 3000; i++) { w.step(0.1); if (w.warpIndex === 0) w.setWarp(10); }
  const st = v => ({ body: v.body.id, onRails: v.onRails, pos: v.pos.toArray(), vel: v.vel.toArray() });
  return { w, a, b, soi, first, ut: w.ut, state: [st(a), st(b)] };
}

test('the World uses the conic trajectory provider by default', () => {
  const w = new World();
  assert.equal(w.trajectory, CONIC_TRAJECTORY);
  assert.ok(CONIC_TRAJECTORY instanceof ConicTrajectory);
});

test('a trajectory provider given to the World is the one that moves vessels on rails', () => {
  const spy = new SpyTrajectory();
  const r = fly(spy);
  assert.equal(r.w.trajectory, spy);
  const mine = r.first.filter(e => e.id === r.a.id);
  assert.deepEqual(mine.map(e => [e.from, e.to]), [[home.id, pell.id], [pell.id, home.id]], 'into Pell\'s SOI and out');
  assert.ok(spy.calls.predict > 0, 'predict used');
  assert.ok(spy.calls.stateAt > 0, 'stateAt used');
  assert.ok(r.soi.some(e => e.id === r.b.id), 'the background vessel crosses an SOI too');
  assert.ok(spy.calls.crossing >= r.soi.length, 'both SOI crossings made by the provider: ' + spy.calls.crossing);
});

test('an SOI-crossing warp ends in bit-identical state with the default provider and with the spy', () => {
  const ref = fly(null), spy = fly(new SpyTrajectory());
  assert.ok(ref.soi.length >= 2, 'the flight crosses SOI boundaries');
  assert.ok(Object.is(ref.ut, spy.ut), `ut ${ref.ut} vs ${spy.ut}`);
  assert.deepEqual(spy.soi, ref.soi);
  for (let k = 0; k < ref.state.length; k++) {
    const x = ref.state[k], y = spy.state[k];
    assert.equal(y.body, x.body); assert.equal(y.onRails, x.onRails);
    for (let i = 0; i < 3; i++) {
      assert.ok(Object.is(x.pos[i], y.pos[i]), `vessel ${k} pos[${i}]: ${x.pos[i]} vs ${y.pos[i]}`);
      assert.ok(Object.is(x.vel[i], y.vel[i]), `vessel ${k} vel[${i}]: ${x.vel[i]} vs ${y.vel[i]}`);
    }
  }
});
