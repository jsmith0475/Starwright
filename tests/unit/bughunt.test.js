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

// ---- second round: the medium findings ----
import { Orbit } from '../../js/core/orbit.js';
import { stockCrafts } from '../../js/core/craft.js';
import * as ASM from '../../js/ui/builder/asm.js';

test('one engine put on the flank of a side tank is mirrored onto every side tank at the same angle', () => {
  // with three or more side tanks the copies used to sit at other angles round their own tanks (thrust off centre)
  for (const n of [2, 3, 4, 6]) {
    const c = new Craft('s'); const [pod] = c.setRoot('probe_wisp'); const [t] = c.attachStack('tank_m800', pod.id, 'bottom');
    c.attachStack('eng_goshawk', t.id, 'bottom');
    const clamps = c.attachRadial('dec_radial', t.id, t.pos.y, 0, n);
    const boosters = c.attachOuter('tank_m400', clamps[0].id);
    const asm = ASM.newAssembly('eng_hornet'); const b0 = boosters[0];
    const spec = ASM.surfaceSpec(c, asm, b0.id, b0.pos.y, b0.rot + Math.PI / 2);
    const made = ASM.attach(c, asm, ASM.symmetryCopies(c, spec, { mode: 'radial', n: 1 }));
    assert.equal(made.length, n, `${n} side tanks: one engine each`);
    for (const f of made) {
      const b = c.getPart(f.parent); let a = (f.rot - b.rot) * 180 / Math.PI; a = ((a % 360) + 540) % 360 - 180;
      near(Math.abs(a), 90, 0.01, `${n} side tanks: engine angle round its own tank`);
    }
    const com = c.centerOfMass(1), cot = c.centerOfThrust('all');
    if (n < 3) continue;   // a pair is mirrored left to right, as wings are: both engines on the same flank by design
    near(cot.x, com.x, 0.02, `${n} side tanks: thrust through the centre (x)`); near(cot.z, com.z, 0.02, `${n} side tanks: thrust through the centre (z)`);
  }
});

test('"capture into orbit" offers no plan once the vessel is past periapsis on its way out', () => {
  const pell = SYSTEM.byId.pell;
  for (const e of [1.4, 0.9]) {
    const w = new World(); const rp = pell.radius + 30e3;
    const o0 = Orbit.fromElements({ a: e > 1 ? -rp / (e - 1) : rp / (1 - e), e, i: 0, lan: 0, argp: 0, M0: 0 }, pell.gm, w.ut - 1200);
    const s = o0.stateAt(w.ut);
    const v = w.spawn(stockCrafts().find(c => c.name === 'Pell Runner'), { body: pell, pos: s.r, vel: s.v });
    w.active = v; for (let i = 0; i < 3; i++) w.step(1 / 30);
    assert.ok(v.pos.dot(v.vel) > 0, 'outbound');
    assert.equal(AP.planCircularize(w, v, 'apoapsis'), null, `e ${e}: no capture point left`);
  }
});

test('a rescue contract never names a Pip already on the roster or in another rescue', () => {
  const career = Career.newGame('career', { seed: 7 });
  for (const m of ['first_launch', 'alt_10km', 'reach_space', 'orbit_verda', 'crew_return']) career.completeMilestone(m);
  const b = career.contracts; const seen = new Set(career.roster.map(p => p.name)); let found = 0;
  for (let i = 0; i < 3000 && found < 12; i++) {
    const r = b.offered.find(c => c.type === 'rescue' && !c._checked);
    if (!r) { b.decline(b.offered[0].id); continue; }
    r._checked = true; found++;
    assert.ok(!seen.has(r.spawn.name), `castaway ${r.spawn.name} is already a Pip of the program`);
    if (found % 2) { seen.add(r.spawn.name); career.roster.push({ ...career.roster[0], name: r.spawn.name }); }   // rescued: now on the roster
    b.decline(r.id);
  }
  assert.ok(found >= 6, `enough rescue offers seen (${found})`);
});

// ---- third round: the low findings ----
test('a part test contract saved before the part was renamed names the part as it is called now', () => {
  const career = Career.newGame('career', { seed: 5 });
  const save = JSON.parse(JSON.stringify(career.toJSON()));
  save.contracts.active = [{ id: 'cX', type: 'test', key: 'test:eng_kestrel', bodyId: 'verda', title: 'Field Test', agency: 'x', text: '', state: 'active',
    objectives: [{ kind: 'stageTest', part: 'eng_kestrel', bodyId: 'verda', altMin: 4000, altMax: 9000, spdMin: 100, spdMax: 400, label: 'Stage it' }],
    reward: { funds: 2200, science: 2, rep: 1 }, penalty: { funds: 500, rep: 2 }, advance: 0, acceptedAt: 0, deadline: 1e9 }];
  const c2 = Career.fromJSON(save);
  assert.equal(c2.contracts.active[0].objectives[0].part, 'eng_goshawk');
});

test('picking the whole craft up by its root and hanging it again keeps staging set by hand', () => {
  const c = stockCrafts().find(x => x.name === 'Skylark II');
  const chute = c.parts.find(p => p.type === 'chute'), sparrow = c.parts.find(p => p.type === 'eng_sparrow');
  c.moveToStage(chute.id, 2); c.moveToStage(sparrow.id, 2); c.removeEmptyStages();
  const names = () => c.stages.map(s => s.map(id => c.getPart(id).type).sort());
  const before = names();
  assert.equal(c.autoStaging, false, 'staging is set by hand');
  const d = ASM.detach(c, c.root.id);
  ASM.attach(c, d.asm, [{ parentId: null, node: 'root', x: 0, y: 0, z: 0, yaw: 0, mirror: false }]);
  assert.equal(c.autoStaging, false, 'still set by hand');
  assert.deepEqual(names(), before);
});

test('an engine mounted pointing up is reported as pointing the wrong way, not as out of propellant', () => {
  const c = stack('up', ['probe_wisp', 'tank_m400', 'eng_goshawk']);
  const eng = c.parts.find(p => p.type === 'eng_goshawk');
  eng.flip = true;
  const w = c.validate();
  const all = w.warnings.join(' | ');
  assert.ok(/wrong way/.test(all) && !/no propellant/.test(all), all);
});

// ---- fourth round: the three that waited for a decision ----
import { analyzeCraft } from '../../js/core/loadcases.js';
import { STRUCT } from '../../js/core/structure.js';

test('the structure readout counts burn-out for methane and oxygen engines, and Shearwater stands it', () => {
  const c = stockCrafts().find(x => x.name === 'Shearwater');
  const r = analyzeCraft(c);
  assert.ok(r.cases.some(n => /stage 1 burn-out/.test(n)), 'burn-out is among the load cases: ' + r.cases.join(', '));
  assert.ok(r.worst.util < STRUCT.WARN, `worst joint ${(r.worst.util * 100).toFixed(0)} % (${r.worst.case}) is under the warning line`);
  assert.ok(r.worst.util > 0.6, 'and it is the burn-out load that sets it (60 % was the figure without it)');
});
