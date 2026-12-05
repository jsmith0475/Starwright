// Engine seams, the system side (docs/ENGINE_SEAMS.md): the body system is built from data (js/core/systemdata.js)
// and every body's position comes from the system's ephemeris provider. The stock build must be the same system,
// to the bit, as the one every flight has used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from '../../js/lib/three.module.min.js';
import { SYSTEM, buildSystem, Body, TOWER, BARGE } from '../../js/core/bodies.js';
import { STOCK_SYSTEM, DEFS } from '../../js/core/systemdata.js';
import { buildSites, TOWER as SITES_TOWER, BARGE as SITES_BARGE } from '../../js/core/sites.js';
import { CONIC_EPHEMERIS } from '../../js/core/ephemeris.js';
import { CENTRAL_GRAVITY } from '../../js/core/gravity.js';

const TIMES = [0, 1, 1234.5, 86400.25, 3.7e7, 9e9, 3.2e12, -5e5];
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
/** Site records without their circular back-references (decks point at their site). */
const plain = v => JSON.parse(JSON.stringify(v, (k, x) => (k === 'site' ? undefined : x)));

test('a fresh build of the stock data is the same system, to the bit', () => {
  const S = buildSystem();
  assert.deepEqual(S.bodies.map(b => b.id), SYSTEM.bodies.map(b => b.id));
  assert.equal(S.bodies.length, DEFS.length);
  const a = new Vector3(), b = new Vector3();
  for (const b0 of SYSTEM.bodies) {
    const b1 = S.byId[b0.id];
    assert.notEqual(b1, b0);
    for (const t of TIMES) {
      for (const f of ['posAt', 'velAt', 'globalPosAt', 'globalVelAt']) {
        b0[f](t, a); b1[f](t, b);
        assert.ok(same(a, b), `${b0.id}.${f}(${t}): ${a.toArray()} vs ${b.toArray()}`);
        assert.ok(same(b0[f](t), a), `${b0.id}.${f}(${t}) without an out vector`);
      }
      assert.equal(b1.rotationAngle(t), b0.rotationAngle(t), `${b0.id} rotation at ${t}`);
    }
    for (const k of ['radius', 'gm', 'surfaceG', 'soi', 'rotPeriod', 'rot0', '_w', 'seaLevel', 'comet']) assert.ok(Object.is(b1[k], b0[k]), `${b0.id}.${k}`);
  }
});

test('the stock build has the same sites, decks and launch site', () => {
  const S = buildSystem();
  assert.deepEqual(plain(S.sites), plain(SYSTEM.sites));
  assert.deepEqual(Object.keys(S.sites), ['pad', 'runway', 'landing', 'barge', 'tower']);
  assert.deepEqual(plain(S.home.decks), plain(SYSTEM.home.decks));
  assert.equal(S.home.decks[0].site, S.sites.barge);
  assert.equal(S.launchSite, S.sites.pad);
  assert.equal(S.home.launchSite, S.sites.pad);
  assert.equal(S.star.id, 'helion');
  assert.equal(S.home.id, 'verda');
  // the numbers the existing imports read are the data's, wherever they are imported from
  assert.equal(TOWER, SITES_TOWER); assert.equal(BARGE, SITES_BARGE);
  assert.equal(STOCK_SYSTEM.sites.tower.spec, TOWER); assert.equal(STOCK_SYSTEM.sites.barge.hull, BARGE);
  assert.equal(SYSTEM.sites.barge.top, SYSTEM.home.seaLevel + BARGE.freeboard);
});

test('buildSites returns the sites it sets on the home body', () => {
  const S = buildSystem();
  const sites = buildSites(S.home, STOCK_SYSTEM.sites);
  assert.equal(S.home.sites, sites);
  assert.equal(S.home.launchSite, sites.pad);
  assert.deepEqual(plain(sites), plain(SYSTEM.sites));
});

test('every body knows its system; the stock system uses the conic ephemeris and central gravity', () => {
  for (const S of [SYSTEM, buildSystem()]) {
    assert.equal(S.ephemeris, CONIC_EPHEMERIS);
    assert.equal(S.gravity, CENTRAL_GRAVITY);
    for (const b of S.bodies) { assert.equal(b.system, S); assert.equal(b.ephemeris, CONIC_EPHEMERIS); }
  }
});

test('a small custom system builds from data, reusing a stock surface', () => {
  const data = {
    star: 'lamp', home: 'clod',
    bodies: [
      { id: 'lamp', name: 'Lamp', type: 'star', parent: null, radius: 1e8, gm: 5e17, rotPeriod: 400000, color: 0xffffff,
        seed: 7, sciMult: 1, spaceBorder: 1e9, surface: 'helion' },
      { id: 'clod', name: 'Clod', type: 'planet', parent: 'lamp', radius: 1e5, surfaceG: 1.5, rotPeriod: 20000,
        orbit: [5e9, 0.1, 2, 10, 20, 0.5], color: 0x808080, seed: 9, sciMult: 2, spaceBorder: 3e4, relief: [-7000, 7000],
        surface: 'pell' },
    ],
    sites: { pad: { name: 'Clod Pad' } },
  };
  const S = buildSystem(data);
  assert.equal(S.bodies.length, 2);
  assert.equal(S.star.id, 'lamp');
  assert.equal(S.home.id, 'clod');
  assert.equal(S.byId.clod.parent, S.star);
  assert.deepEqual(S.byId.clod.biomes, SYSTEM.byId.pell.biomes);
  assert.ok(Number.isFinite(S.byId.clod.terrainHeight(new Vector3(1, 0.2, 0.3))));
  assert.equal(S.launchSite, S.sites.pad);
  assert.equal(S.sites.pad.name, 'Clod Pad');
  assert.equal(S.home.decks, undefined);
  assert.ok(S.byId.clod.globalPosAt(1000).length() > 4e9);
  for (const b of S.bodies) assert.equal(b.system, S);
});

test('a body with no surface of its own and none named is refused, by name', () => {
  const def = { id: 'nowhere', name: 'Nowhere', type: 'planet', parent: null, radius: 1e5, surfaceG: 1, rotPeriod: 1000, seed: 1 };
  assert.throws(() => new Body(def, null), e => e instanceof Error && /nowhere/.test(e.message));
  assert.throws(() => new Body({ ...def, surface: 'nosuch' }, null), /nowhere/);
});

test('a provider passed to buildSystem is what the bodies ask for positions', () => {
  const calls = [];
  const fake = {
    kind: 'fake',
    posAt(body, t, out = new Vector3()) { calls.push(['posAt', body.id, t]); return out.set(1, 2, t); },
    velAt(body, t, out = new Vector3()) { calls.push(['velAt', body.id, t]); return out.set(3, 4, t); },
    globalPosAt(body, t, out = new Vector3()) { calls.push(['globalPosAt', body.id, t]); return out.set(5, 6, t); },
    globalVelAt(body, t, out = new Vector3()) { calls.push(['globalVelAt', body.id, t]); return out.set(7, 8, t); },
  };
  const gravity = { kind: 'test', perturbs: false, gm: b => b.gm, centralFactor: (b, R) => -b.gm / (R * R * R), perturbation: (b, p, t, out) => out.set(0, 0, 0) };
  const S = buildSystem(STOCK_SYSTEM, { ephemeris: fake, gravity });
  assert.equal(S.ephemeris, fake);
  assert.equal(S.gravity, gravity);
  const pell = S.byId.pell, out = new Vector3();
  assert.equal(pell.ephemeris, fake);
  assert.equal(pell.posAt(9, out), out);
  assert.deepEqual(out.toArray(), [1, 2, 9]);
  assert.deepEqual(pell.velAt(10).toArray(), [3, 4, 10]);
  assert.deepEqual(pell.globalPosAt(11).toArray(), [5, 6, 11]);
  assert.deepEqual(pell.globalVelAt(12).toArray(), [7, 8, 12]);
  assert.deepEqual(calls, [['posAt', 'pell', 9], ['velAt', 'pell', 10], ['globalPosAt', 'pell', 11], ['globalVelAt', 'pell', 12]]);
  // the stock system is untouched
  assert.equal(SYSTEM.byId.pell.ephemeris, CONIC_EPHEMERIS);
});

test('a body built outside any system uses the conic ephemeris', () => {
  const b = new Body(DEFS[0], null);
  assert.equal(b.system, null);
  assert.equal(b.ephemeris, CONIC_EPHEMERIS);
  assert.deepEqual(b.globalPosAt(5).toArray(), [0, 0, 0]);
});
