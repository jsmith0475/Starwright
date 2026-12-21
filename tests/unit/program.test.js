// The flight program (fixed chain of milestone missions) and the live read-outs the in-flight mission tracker shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Career, MILESTONES, PROGRAM, programStep, programConditions, milestoneDef } from '../../js/core/career.js';
import { objectiveConditions } from '../../js/core/contracts.js';
import { SYSTEM } from '../../js/core/bodies.js';
import { PARTS } from '../../js/core/parts.js';

const verda = { id: 'verda', radius: 6.4e5, atmo: { height: 72000 }, spaceBorder: 250000, sciMult: 1, parent: { id: 'helion' } };
const ship = (over = {}) => ({ id: 7, name: 'T', type: 'ship', body: verda, altitude: 0, airspeed: 0, landed: false, splashed: false, situation: 'flying',
  parts: new Map([[1, { def: PARTS.pod_acorn, crew: ['Juno'] }]]), stages: [], ...over });

test('the program is built from milestones, in a fixed order, with no step twice', () => {
  assert.ok(PROGRAM.length >= 40, 'covers the whole system (' + PROGRAM.length + ' steps)');
  const ids = PROGRAM.map(s => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of PROGRAM) {
    const m = milestoneDef(s.id);
    assert.ok(m, s.id + ' is a milestone');
    assert.equal(s.title, m.title); assert.equal(s.funds, m.funds); assert.equal(s.science, m.science); assert.equal(s.rep, m.rep);
    assert.ok(s.chapter && s.desc && s.how, s.id + ' has a chapter, a description and a how-to line');
    assert.equal(PROGRAM[s.index], s);
    assert.equal(programStep(s.id), s);
  }
  assert.deepEqual(ids.slice(0, 6), ['first_launch', 'alt_10km', 'reach_space', 'orbit_verda', 'crew_return', 'eva_space']);
  assert.deepEqual(ids.slice(6, 10), ['pell_flyby', 'pell_orbit', 'pell_landing', 'pell_return']);
  assert.deepEqual(ids.slice(10, 14), ['ost_flyby', 'ost_orbit', 'ost_landing', 'ost_return']);
  assert.equal(ids[14], 'escape_verda');
  assert.ok(MILESTONES.length > PROGRAM.length, 'flags and the like stay plain milestones');
});

test('every other world gets flyby, orbit, landing and return (no landing on a gas giant), moons after their planet', () => {
  const ids = PROGRAM.map(s => s.id);
  for (const b of SYSTEM.bodies) {
    if (b.type === 'star' || b.id === 'verda') continue;
    const kinds = PROGRAM.filter(s => s.bodyId === b.id && s.id !== 'escape_verda').map(s => s.kind);
    assert.deepEqual(kinds, b.gas ? ['flyby', 'orbit'] : ['flyby', 'orbit', 'landing', 'return'], b.id);
    if (b.type === 'moon' && b.parent.id !== 'verda') assert.ok(ids.indexOf(b.id + '_flyby') > ids.indexOf(b.parent.id + '_flyby'), b.id + ' follows ' + b.parent.id);
  }
});

test('the next step follows what has been flown, in every mode; rewards depend on the mode', () => {
  for (const mode of ['career', 'science', 'sandbox']) {
    const c = Career.newGame(mode, { seed: 3 });
    let st = c.programStatus();
    assert.equal(st.total, PROGRAM.length); assert.equal(st.done, 0); assert.equal(st.next.id, 'first_launch'); assert.equal(st.chapter, 'First flights');
    const funds0 = c.funds;
    c.onEvent('liftoff', { vessel: ship({ situation: 'flying', altitude: 5 }) }, { ut: 10, flags: [], vessels: [] });
    st = c.programStatus();
    assert.equal(st.done, 1, mode + ': lifting off flies the first mission');
    assert.equal(c.nextProgramStep().id, 'alt_10km');
    c.onEvent('tick', { vessel: ship({ altitude: 12000 }) }, { ut: 60, flags: [], vessels: [] });
    assert.equal(c.nextProgramStep().id, 'reach_space');
    const r = c.programRewards('reach_space'), m = milestoneDef('reach_space');
    assert.deepEqual(r, { funds: mode === 'career' ? m.funds : 0, science: mode === 'sandbox' ? 0 : m.science, rep: mode === 'career' ? m.rep : 0 });
    if (mode === 'career') assert.ok(c.funds > funds0, 'career: the missions paid');
    // a later step flown early does not move "next" backwards or forwards
    c.completeMilestone('pell_flyby');
    assert.equal(c.nextProgramStep().id, 'reach_space');
    // and the chain survives a save
    const again = Career.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
    assert.equal(again.programStatus().done, c.programStatus().done);
    assert.equal(again.nextProgramStep().id, 'reach_space');
  }
});

test('finishing every step leaves no next mission', () => {
  const c = Career.newGame('sandbox', { seed: 1 });
  for (const s of PROGRAM) c.completeMilestone(s.id);
  const st = c.programStatus();
  assert.equal(st.next, null); assert.equal(st.done, st.total); assert.equal(c.nextProgramStep(), null);
});

test('program steps: fixed condition lines with a live read-out', () => {
  const at = (id, over) => programConditions(id, ship(over)).conditions;
  assert.deepEqual(at('alt_10km', { altitude: 4200 }), [{ text: 'Altitude above 10 km', ok: false, now: '4.2 km' }]);
  assert.equal(at('alt_10km', { altitude: 25000 })[0].ok, true);
  assert.deepEqual(at('reach_space', { altitude: 36000 }), [{ text: 'Altitude above 72 km', ok: false, now: '36 km' }]);
  assert.equal(at('alt_10km', { body: { id: 'pell', radius: 2e5 } })[0].now, '—', 'at another world: no figure');
  assert.deepEqual(programConditions('first_launch', ship()), { conditions: [], status: null }, 'a step that is simply done or not');
  assert.deepEqual(programConditions('alt_10km'), { conditions: [{ text: 'Altitude above 10 km', ok: null, now: '' }], status: null }, 'without a vessel: the line alone');
  // an orbit counts once the low point clears the air (the vessel's own test for "in orbit")
  assert.deepEqual(at('orbit_verda', { situation: 'suborbital', orbit: { periapsis: verda.radius + 36000, apoapsis: verda.radius + 90000 } }),
    [{ text: 'Low point above 72 km', ok: false, now: '36 km' }]);
  assert.equal(at('orbit_verda', { situation: 'orbit', orbit: { periapsis: verda.radius + 80000, apoapsis: verda.radius + 90000 } })[0].ok, true);
  assert.equal(at('orbit_verda', {})[0].now, '—', 'no orbit yet');
  assert.equal(at('orbit_verda', { getOrbit: () => ({ periapsis: verda.radius - 400000, apoapsis: verda.radius + 20000 }) })[0].now, 'below ground');
});

const reach = { kind: 'reach', bodyId: 'verda', altMin: 12000, crew: 1, done: false, label: 'x' };
const stageTest = { kind: 'stageTest', part: 'srb_ember', bodyId: 'verda', altMin: 20000, altMax: 25000, spdMin: 440, spdMax: 500, done: false };
const orbit = { kind: 'orbit', bodyId: 'verda', apMin: 75000, apMax: 120000, peMin: 75000, peMax: null, hold: 2, done: false };
const satellite = { kind: 'orbit', bodyId: 'verda', apMin: 92000, apMax: 108000, peMin: 92000, peMax: 108000, incMin: 75, incMax: 105, uncrewed: true, needs: ['antenna', 'solar'], hold: 4, done: false };
const station = { kind: 'station', bodyId: 'verda', seats: 4, ports: 2, peMin: 85000, hold: 3, done: false };
const drive = { kind: 'drive', bodyId: 'verda', distance: 2000, driven: 500, done: false };
const tour = { kind: 'achieve', been: { space: true }, crew: 3, done: false };
const rescue = { kind: 'rescue', name: 'Old Tobble', done: false };
const lowOrbit = { apoapsis: verda.radius + 200000, periapsis: verda.radius + 60000, inclination: 0 };

test('contract objectives: fixed condition lines, ticked live, never changing the objective', () => {
  const before = JSON.stringify(reach);
  assert.deepEqual(objectiveConditions(reach, ship({ altitude: 3000 })), { conditions: [
    { text: 'Altitude above 12 km', ok: false, now: '3 km' }, { text: 'A Pip aboard', ok: true, now: '1 aboard' }], status: null });
  assert.deepEqual(objectiveConditions(reach, ship({ altitude: 3000, parts: new Map([[1, { def: PARTS.pod_acorn, crew: [] }]]) })).conditions[1],
    { text: 'A Pip aboard', ok: false, now: '0 aboard' });
  assert.equal(objectiveConditions(reach, ship({ body: { id: 'pell', radius: 2e5 } })).conditions[0].now, '—', 'at another world');
  assert.equal(JSON.stringify(reach), before);
  assert.deepEqual(objectiveConditions({ ...reach, done: true }, ship()), { conditions: [], status: null }, 'a done objective has nothing left to ask');
  assert.deepEqual(objectiveConditions(reach), { conditions: [{ text: 'Altitude above 12 km', ok: null, now: '' }, { text: 'A Pip aboard', ok: null, now: '' }], status: null },
    'Mission Control (no vessel): the lines alone');

  // the field test: an altitude window and a surface-speed window, and when to stage
  const fly = over => objectiveConditions(stageTest, ship(over));
  assert.deepEqual(fly({ altitude: 21300, airspeed: 512 }), { conditions: [
    { text: 'Altitude 20–25 km', ok: true, now: '21.3 km' }, { text: 'Surface speed 440–500 m/s', ok: false, now: '512 m/s' }],
    status: { text: 'Stage it when both are met', ok: false } });
  assert.deepEqual(fly({ altitude: 21300, airspeed: 470 }).status, { text: 'Stage it now', ok: true });
  assert.equal(fly({ altitude: 21300, airspeed: 470, orbitalSpeed: 690 }).conditions[1].ok, true, 'surface speed counts, not orbital speed');
  assert.deepEqual(fly({ body: { id: 'pell', radius: 2e5 } }).status, { text: 'Not at Verda', ok: false });

  // an orbit: a line for each limit, then holding
  const r = objectiveConditions(orbit, ship({ situation: 'orbit', orbit: lowOrbit }), { ut: 0 });
  assert.deepEqual(r.conditions, [{ text: 'High point below 120 km', ok: false, now: '200 km' }, { text: 'Low point above 75 km', ok: false, now: '60 km' }]);
  assert.deepEqual(r.status, { text: 'Hold all of them for 2 s', ok: false });
  assert.equal(objectiveConditions(orbit, ship({ situation: 'suborbital' })).status.text, 'Not in orbit yet');
  assert.deepEqual(objectiveConditions({ ...orbit, held: 1 }, ship({ situation: 'orbit', orbit: lowOrbit }), { ut: 0 }).status, { text: 'Holding: 1 of 2 s', ok: true });
  assert.deepEqual(objectiveConditions(satellite).conditions.map(c => c.text),
    ['High point below 108 km', 'Low point 92–108 km', 'Inclination 75–105°', 'No crew aboard', 'Engines off', 'An antenna aboard', 'A solar panel aboard']);
  assert.deepEqual(objectiveConditions(station).conditions.map(c => c.text),
    ['Low point above 85 km', 'Seats for 4', 'Two vessels docked together', 'Power: a solar panel or a generator', 'An antenna aboard', 'Engines off']);

  // the rest
  assert.deepEqual(objectiveConditions(drive, ship()).conditions, [{ text: 'Powered wheels', ok: false, now: '' }, { text: 'Drive 2 km on Verda', ok: false, now: '0.5 km' }]);
  assert.deepEqual(objectiveConditions(tour, ship()).conditions, [{ text: 'At least 3 Pips aboard', ok: false, now: '1 aboard' }]);
  assert.deepEqual(objectiveConditions(rescue, ship()).conditions, [{ text: 'Old Tobble aboard', ok: false, now: '' }]);
  assert.deepEqual(objectiveConditions({ kind: 'recover', been: { space: true } }, ship()), { conditions: [], status: null });
  assert.deepEqual(objectiveConditions({ kind: 'land', bodyId: 'pell' }, ship()), { conditions: [], status: null });
  assert.deepEqual(objectiveConditions(null, null), { conditions: [], status: null });
});

test('the condition lines never come or go in flight: only ticks and figures change, so the panel keeps its height', () => {
  const states = [null, ship(), ship({ altitude: 21300, airspeed: 470 }), ship({ situation: 'orbit', orbit: lowOrbit }), ship({ situation: 'suborbital' }),
    ship({ body: { id: 'pell', radius: 2e5 } }), ship({ type: 'debris' }), ship({ thrust: 5000, parts: new Map() })];
  const shape = r => JSON.stringify({ lines: r.conditions.map(c => c.text), status: !!r.status });
  for (const o of [reach, stageTest, orbit, satellite, station, drive, tour, rescue, { ...orbit, held: 1 }]) {
    const base = shape(objectiveConditions(o));
    for (const v of states) assert.equal(shape(objectiveConditions(o, v, { ut: 0 })), base, o.kind);
  }
  for (const step of PROGRAM) {
    const base = shape(programConditions(step.id));
    for (const v of states) assert.equal(shape(programConditions(step.id, v, 0)), base, step.id);
  }
});

// ---------------------------------------------------------------------- starting parts and the first missions
import { World } from '../../js/core/world.js';
import { Craft, stockCrafts } from '../../js/core/craft.js';
import { TECH_TREE } from '../../js/core/career.js';

const START = Object.values(PARTS).filter(p => p.tech === 'start' && !p.hidden && p.cat !== 'internal');
const startIds = new Set(START.map(p => p.id));
/** Fly a craft straight up at full throttle, staging when the engines stop. → highest altitude (m) and whether it left the pad. */
function ascend(craft) {
  const w = new World(), v = w.launch(craft, { crew: ['Juno'] });
  v.ctrl.throttle = 1; v.ctrl.sas = true; w.stage();
  let max = 0, staged = 1, lifted = false;
  for (let t = 0; t < 1200; t += 0.05) {
    w.step(0.05);
    const a = w.active; if (!a) break;
    if (a.situation !== 'prelaunch' && a.altitude > 5) lifted = true;
    max = Math.max(max, a.altitude);
    if (t > 2 && a.thrust === 0 && staged < craft.stages.length - 1) { w.stage(); staged++; }      // keep the parachute stage for the way down
    if (a.altitude < max - 3000) break;
  }
  return { max, lifted };
}

test('a new career starts with parts that all have a use', () => {
  assert.deepEqual([...Career.newGame('career').tech], ['start']);
  assert.ok(START.some(p => p.cat === 'command'), 'something to sit in');
  assert.ok(START.some(p => p.engine), 'something to push with');
  assert.ok(START.some(p => /chute/.test(p.id)), 'something to come down under');
  // no dead weight: a tank needs an engine that drinks from it
  const burns = new Set();
  for (const p of START) if (p.engine) burns.add(p.engine.type === 'solid' ? 'solid' : 'fuel');
  for (const p of START) {
    for (const r of Object.keys(p.res || {})) {
      if (r === 'fuel' || r === 'solid') assert.ok(burns.has(r), `${p.name} carries ${r} and no starting engine burns it`);
    }
    if (p.cat === 'tanks') assert.ok(START.some(q => q.engine && q.engine.type !== 'solid'), `${p.name} is a liquid tank with no liquid engine to feed`);
    if (p.cat === 'aero' && /^nose/.test(p.id)) assert.fail(`${p.name}: the capsule's top carries the parachute, so a nose cone has nowhere to go yet`);
  }
  // the tanks arrive with the first liquid engine, in the cheapest node
  const first = TECH_TREE.find(n => n.id === 'basic_rocketry');
  assert.equal(first.cost, 5);
  for (const id of ['tank_m100', 'tank_m200']) assert.equal(PARTS[id].tech, 'basic_rocketry');
  assert.ok(Object.values(PARTS).some(p => p.tech === 'basic_rocketry' && p.engine && p.engine.type !== 'solid'));
});

test('the first three program missions can be flown with starting parts', () => {
  assert.deepEqual(PROGRAM.slice(0, 3).map(s => s.id), ['first_launch', 'alt_10km', 'reach_space']);
  // 1 and 2: the stock Hopper I (capsule, one booster, parachute, fins) is all starting parts
  const hopper = stockCrafts().find(c => c.name === 'Hopper I');
  for (const p of hopper.parts) assert.ok(startIds.has(p.type), p.type + ' is a starting part');
  const a = ascend(hopper);
  assert.ok(a.lifted, 'Hopper I leaves the pad');
  assert.ok(a.max > 10000, `Hopper I climbs past 10 km (${Math.round(a.max / 1000)} km)`);
  // 3: two boosters, one above the other, reach space
  const c = new Craft('Two Embers'); const [pod] = c.setRoot('pod_acorn'); c.attachStack('chute', pod.id, 'top');
  let cur = pod, last = null;
  for (const t of ['dec_m', 'srb_ember', 'dec_m', 'srb_ember']) { assert.ok(startIds.has(t), t + ' is a starting part'); const [p] = c.attachStack(t, cur.id, 'bottom'); assert.ok(p, 'attached ' + t); cur = last = p; }
  c.attachRadial('fin', last.id, last.pos.y - 0.8, Math.PI / 4, 3);
  c.autoStage();
  const b = ascend(c);
  const edge = SYSTEM.byId.verda.atmo.height;
  assert.ok(b.max > edge, `two stacked Embers leave the atmosphere (${Math.round(b.max / 1000)} km of ${edge / 1000} km)`);
  // and the science the first two missions pay opens the node with the liquid engine
  const sci = PROGRAM[0].science + PROGRAM[1].science;
  assert.ok(sci >= TECH_TREE.find(n => n.id === 'basic_rocketry').cost, `first launch + 10 km pay ${sci} science`);
  // the how-to lines only name parts the player has
  assert.match(programStep('reach_space').how, /Ember/);
});

test('no two contracts on the board or in the book share a title', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const c = Career.newGame('career');
    c.contracts.seed = seed * 7919;
    c.contracts.offered = []; c.contracts.refresh();
    for (let round = 0; round < 60; round++) {
      const all = [...c.contracts.offered, ...c.contracts.active];
      const titles = all.map(k => k.title);
      assert.equal(new Set(titles).size, titles.length, `seed ${seed}, round ${round}: ${titles.join(' | ')}`);
      // churn: accept one when there is room, decline another, move the clock, earn a little standing
      const o = c.contracts.offered;
      if (o.length && c.contracts.active.length < c.contracts.maxActive && round % 3 === 0) c.contracts.accept(o[0].id);
      else if (o.length) c.contracts.decline(o[o.length - 1].id);
      if (round % 10 === 9) { c.reputation += 12; for (const id of ['first_launch', 'alt_10km', 'reach_space', 'orbit_verda']) c.milestones.add(id); }
      c.ut += 19800 * 2; c.contracts.refresh();
    }
  }
});
