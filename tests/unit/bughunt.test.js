// Regression tests for the faults found in the bug hunt of 5 December 2026 (maneuver bookkeeping, staging on the
// ground, saving a flight). Each test names the fault it guards; the numbers quoted are what main gave before the fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from '../../js/lib/three.module.min.js';
import { World } from '../../js/core/world.js';
import { Craft } from '../../js/core/craft.js';
import { SYSTEM } from '../../js/core/bodies.js';
import { Career } from '../../js/core/career.js';
import * as AP from '../../js/core/autopilot.js';

const home = SYSTEM.home;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || 'value'}: ${a} vs ${b} (tol ${tol})`);

function stack(name, types) {
  const c = new Craft(name);
  const [root] = c.setRoot(types[0]);
  let cur = root;
  for (const t of types.slice(1)) { const [p] = c.attachStack(t, cur.id, 'bottom'); assert.ok(p, 'attach ' + t); cur = p; }
  c.autoStage();
  return c;
}
function inOrbit(craft, alt = 150e3, crew = []) {
  const w = new World();
  const v = w.launch(craft, { crew });
  const R = home.radius + alt;
  w.vessels.length = 0;
  w.spawn(v, { body: home, pos: new Vector3(R, 0, 0), vel: new Vector3(0, 0, -Math.sqrt(home.gm / R)) });
  w.active = v;
  return { w, v };
}

test('a maneuver burn that runs across a staging delivers the node, not the node plus the first stage', () => {
  // strong lower stage with little propellant, weak upper stage: the burn starts before the vessel's own
  // bookkeeping window opens (800 m/s was flown as 988 m/s)
  const { w, v } = inOrbit(stack('two', ['probe_wisp', 'tank_m800', 'tank_m800', 'eng_moth', 'dec_m', 'tank_m400', 'eng_goshawk']));
  for (const p of v.partList) if (p.def.id === 'tank_m400') p.res.fuel = 700;
  v._updateMass();
  w.stage(v); v.ctrl.throttle = 0; v.updateTelemetry(w.ut);
  const dv0 = v.estimateDeltaV();
  v.addNode(w.ut + 900, { prograde: 800 });
  const c = AP.fly(w, AP.executeNode(w, v, { useWarp: true }), { maxSim: 4000 });
  assert.ok(c.done && !c.failed, 'the program finished');
  assert.ok(c.log.some(l => /staged/.test(l.msg)), 'the burn did cross a staging');
  near(dv0 - v.estimateDeltaV(), 800, 8, 'delta-v spent on an 800 m/s node');
});

test('a node edited after its burn began is what guidance flies', () => {
  const { w, v } = inOrbit(stack('one', ['probe_wisp', 'tank_m800', 'eng_moth']), 200e3);
  w.stage(v);
  const node = v.addNode(w.ut + 30, { prograde: 100, normal: 0, radial: 0 });
  v.ctrl.throttle = 1;
  for (let i = 0; i < 600 && !node.rem; i++) w.step(1 / 30);
  assert.ok(node.rem, 'the remainder was frozen once the engine fired');
  v.ctrl.throttle = 0; for (let i = 0; i < 5; i++) w.step(1 / 30);
  const before = v.burnVector(w.ut).length();
  node.dv.prograde = 300;                                   // what the map's delta-v field does
  near(v.burnVector(w.ut).length(), before + 200, 3, 'remaining burn after adding 200 m/s to the plan');
  node.dv.prograde = 100;
  near(v.burnVector(w.ut).length(), before, 3, 'and back again');
  // the remainder and the plan it belongs to both survive a save
  const v2 = World.fromJSON(w.toJSON()).active;
  near(v2.burnVector(w.ut).length(), before, 1e-6, 'after a save and load');
  v2.nodes[0].dv.prograde = 300;
  near(v2.burnVector(w.ut).length(), before + 200, 3, 'an edit after the load still counts');
});

function landedLander() {
  const w = new World();
  const c = stack('Lander', ['pod_acorn', 'tank_m200', 'eng_sparrow', 'dec_m', 'tank_m400', 'eng_sparrow']);
  const v = w.launch(c, { crew: ['Ada'] });
  const dec = v.partList.find(p => p.def.id === 'dec_m');
  v.stages = [[dec.id]]; v.stageIndex = 0;
  for (let i = 0; i < 120; i++) w.step(1 / 60);
  return { w, v };
}
const podAlt = v => v.partWorldPos(v.partList.find(p => p.def.id === 'pod_acorn')).length() - home.radius;

test('dropping a stage from a standing vessel leaves the rest where it stood, crew alive', () => {
  const { w, v } = landedLander();
  const lost = [];
  w.on('*', (d, t) => { if (t === 'crewLost' || t === 'destroyed' || t === 'vesselStrike') lost.push(t); });
  const h0 = podAlt(v);
  w.stage(v);
  for (let i = 0; i < 600; i++) w.step(1 / 60);
  assert.ok(!v.dead && v.crew.includes('Ada'), 'the upper stage and its Pip are still there');
  near(podAlt(v), h0, 0.05, 'capsule height after the stage was dropped (it sank 2.6 to 4.85 m)');
  assert.deepEqual(lost, [], 'nothing struck or was destroyed');
});

test('a stage dropped from a landed vessel during fast warp appears beside it', () => {
  const { w, v } = landedLander();
  w.setWarp(5);
  for (let i = 0; i < 600; i++) w.step(1 / 60);
  const ev = w.stage(v);
  const deb = ev.find(e => e.type === 'decouple').debris;
  w.step(1 / 60);
  assert.ok(!deb.dead, 'the dropped stage survives');
  assert.ok(deb.pos.distanceTo(v.pos) < 50, `dropped stage ${deb.pos.distanceTo(v.pos).toFixed(0)} m from the vessel (was 20 km at 10x)`);
});

test('the flight log does not hand a dead vessel\'s record to the next vessel with its number', () => {
  const c = Career.newGame('career');
  c.flightLog['1'] = { reachedSpace: true, landedOn: ['pell'], visited: ['verda', 'pell'], orbited: ['verda'] };
  c.flightLog['2'] = { reachedSpace: false, landedOn: [], visited: [], orbited: [] };
  c.pruneFlightLog([2]);
  assert.deepEqual(Object.keys(c.flightLog), ['2']);
  c.pruneFlightLog([]);
  assert.deepEqual(c.flightLog, {});
});

test('crew marked on a mission with no vessel in the save come home; crew aboard stay assigned', () => {
  const c = Career.newGame('career');
  const [a, b] = c.availableCrew().map(p => p.name);
  c.assignCrew([a, b]);
  c.flightState = { vessels: [{ parts: [{ crew: [a] }] }] };
  assert.deepEqual(c.reconcileCrew(), [b]);
  assert.ok(!c.availableCrew().some(p => p.name === a) && c.availableCrew().some(p => p.name === b));
  c.flightState = null;
  assert.deepEqual(c.reconcileCrew(), [a]);
});

test('planted flags are saved with the program', () => {
  const c = Career.newGame('career');
  c.flags = [{ name: 'Tranquil Spot', bodyId: 'pell', dir: { x: 1, y: 0, z: 0 } }];
  const back = Career.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
  assert.equal(back.flags.length, 1);
  assert.equal(back.flags[0].name, 'Tranquil Spot');
});
