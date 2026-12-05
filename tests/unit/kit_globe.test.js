// Unit tests for kit/js/globe.js: orthographic projection, inverse, graticule, orbit rings, site hit test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GLOBE_DEG, clampLat, wrapLon, normView, globeBasis, project, unproject, graticule, orbitPath, nearestSite }
  from '../../kit/js/globe.js';

const near = (a, b, eps = 1e-9, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg || ''} expected ${b}, got ${a}`);
const angle = (a, b) => { const d = Math.abs(wrapLon(a - b)); return d; };

test('wrapLon and clampLat', () => {
  assert.equal(wrapLon(0), 0);
  assert.equal(wrapLon(180), -180);
  assert.equal(wrapLon(-180), -180);
  near(wrapLon(190), -170);
  near(wrapLon(-190), 170);
  near(wrapLon(540), -180);
  near(wrapLon(725), 5);
  near(wrapLon(-725), -5);
  assert.equal(clampLat(95), 90);
  assert.equal(clampLat(-120), -90);
  assert.equal(clampLat(12.5), 12.5);
  assert.deepEqual(normView({ lat: 100, lon: 200 }), { lat: 90, lon: -160, zoom: 1 });
  assert.deepEqual(normView({ lat: 0, lon: 0, zoom: 2 }), { lat: 0, lon: 0, zoom: 2 });
  assert.deepEqual(normView({ lat: 0, lon: 0, zoom: -1 }).zoom, 1);
});

test('basis is right-handed and orthonormal', () => {
  for (const v of [{ lat: 0, lon: 0 }, { lat: 37, lon: -122 }, { lat: -80, lon: 170 }, { lat: 90, lon: 0 }]) {
    const { e, n, f } = globeBasis(v);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const a of [e, n, f]) near(dot(a, a), 1, 1e-12);
    near(dot(e, n), 0, 1e-12); near(dot(e, f), 0, 1e-12); near(dot(n, f), 0, 1e-12);
    // e x n = f, so x right / y up / z toward the viewer
    const c = [e[1] * n[2] - e[2] * n[1], e[2] * n[0] - e[0] * n[2], e[0] * n[1] - e[1] * n[0]];
    for (let i = 0; i < 3; i++) near(c[i], f[i], 1e-12);
  }
});

test('the centre of the view projects to 0,0 facing the viewer', () => {
  for (const v of [{ lat: 0, lon: 0 }, { lat: 45, lon: 100 }, { lat: -33.9, lon: -71.6 }, { lat: 89, lon: -179 }]) {
    const p = project(v.lat, v.lon, v);
    near(p.x, 0, 1e-12); near(p.y, 0, 1e-12); near(p.z, 1, 1e-12);
    assert.equal(p.visible, true);
  }
});

test('hand-worked points from a view at lat 0 lon 0', () => {
  const v = { lat: 0, lon: 0 };
  let p = project(0, 90, v); near(p.x, 1); near(p.y, 0); near(p.z, 0); assert.equal(p.visible, true);
  p = project(0, -90, v); near(p.x, -1); near(p.y, 0);
  p = project(90, 0, v); near(p.x, 0); near(p.y, 1); near(p.z, 0);
  p = project(-90, 0, v); near(p.x, 0); near(p.y, -1);
  p = project(0, 30, v); near(p.x, 0.5); near(p.y, 0); near(p.z, Math.sqrt(3) / 2);
  p = project(30, 0, v); near(p.x, 0); near(p.y, 0.5);
  p = project(45, 45, v); near(p.x, 0.5); near(p.y, Math.SQRT1_2); near(p.z, 0.5);
});

test('hand-worked points from a view at lat 90 (north pole up front)', () => {
  const v = { lat: 90, lon: 0 };
  // looking down on the pole with lon 0 at the bottom: lon 90 E lies to the right
  let p = project(0, 90, v); near(p.x, 1); near(p.y, 0); near(p.z, 0);
  p = project(0, 0, v); near(p.x, 0); near(p.y, -1);
  p = project(60, 180, v); near(p.x, 0); near(p.y, 0.5); near(p.z, Math.sqrt(3) / 2);
});

test('a point 90 degrees away is on the limb; the antipode is hidden', () => {
  const views = [{ lat: 0, lon: 0 }, { lat: 20, lon: 40 }, { lat: -50, lon: 150 }];
  for (const v of views) {
    const B = globeBasis(v);
    // walk 90 degrees from the centre along several bearings using the basis directly
    for (let k = 0; k < 12; k++) {
      const a = k * 30 * GLOBE_DEG;
      const q = [0, 1, 2].map(i => Math.cos(a) * B.e[i] + Math.sin(a) * B.n[i]);
      const lat = Math.asin(q[2]) / GLOBE_DEG, lon = Math.atan2(q[1], q[0]) / GLOBE_DEG;
      const p = project(lat, lon, v);
      near(Math.hypot(p.x, p.y), 1, 1e-9, 'on limb');
      near(p.z, 0, 1e-9);
      assert.equal(p.visible, true);
    }
    const anti = project(-v.lat, v.lon + 180, v);
    assert.equal(anti.visible, false);
    near(anti.z, -1, 1e-12);
    near(anti.x, 0, 1e-12); near(anti.y, 0, 1e-12);
  }
  // just past the limb is hidden
  assert.equal(project(0, 90.5, { lat: 0, lon: 0 }).visible, false);
  assert.equal(project(0, 89.5, { lat: 0, lon: 0 }).visible, true);
});

test('longitude wraps at 180 in projection and in the view', () => {
  const a = project(10, 179, { lat: 0, lon: -179 });
  const b = project(10, -181, { lat: 0, lon: 181 });
  near(a.x, b.x, 1e-12); near(a.y, b.y, 1e-12);
  near(a.x, -Math.cos(10 * GLOBE_DEG) * Math.sin(2 * GLOBE_DEG), 1e-12, 'lon 179 is 2 deg west of lon -179');
  const c = project(0, 180, { lat: 0, lon: -180 });
  near(c.x, 0, 1e-12); near(c.z, 1, 1e-12);
});

test('unproject(project(p)) round-trips to 1e-9', () => {
  const views = [{ lat: 0, lon: 0 }, { lat: 33, lon: -118 }, { lat: -70, lon: 175 }, { lat: 5, lon: 179.9 }];
  let n = 0;
  for (const v of views) {
    for (let lat = -85; lat <= 85; lat += 5) {
      for (let lon = -180; lon < 180; lon += 7) {
        const p = project(lat, lon, v);
        if (p.z < 1e-3) continue; // near the limb latitude is ill-conditioned; skip grazing points
        const g = unproject(p.x, p.y, v);
        assert.ok(g);
        near(g.lat, lat, 1e-9, `lat at ${lat},${lon}`);
        assert.ok(angle(g.lon, lon) <= 1e-9, `lon at ${lat},${lon}: ${g.lon}`);
        n++;
      }
    }
  }
  assert.ok(n > 500);
});

test('unproject: centre, limb and off-disc', () => {
  const v = { lat: 12, lon: 34 };
  const c = unproject(0, 0, v); near(c.lat, 12); near(c.lon, 34);
  const r = unproject(1, 0, { lat: 0, lon: 0 }); near(r.lat, 0); near(r.lon, 90);
  const t = unproject(0, 1, { lat: 0, lon: 0 }); near(t.lat, 90);
  assert.equal(unproject(0.8, 0.8, v), null);
  assert.equal(unproject(1.0001, 0, v), null);
  assert.equal(unproject(NaN, 0, v), null);
});

test('graticule runs never include hidden points and cover both families', () => {
  for (const v of [{ lat: 0, lon: 0 }, { lat: 40, lon: -100 }, { lat: -89, lon: 12 }, { lat: 90, lon: 0 }]) {
    const runs = graticule(15, v);
    assert.ok(runs.length > 10);
    let pts = 0;
    for (const run of runs) {
      assert.ok(run.length >= 2);
      for (const p of run) {
        assert.ok(p.z >= 0, `hidden point z=${p.z}`);
        assert.ok(Math.hypot(p.x, p.y) <= 1 + 1e-12);
        pts++;
      }
      // finely sampled: consecutive points are close
      for (let i = 1; i < run.length; i++) assert.ok(Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y) < 0.06);
    }
    assert.ok(pts > 500);
  }
  // from lat 0 lon 0 the visible meridians are -90..90 (13 at 15 deg); parallels -75..75 (11), each a single run
  const runs = graticule(15, { lat: 0, lon: 0 });
  assert.equal(runs.length, 13 + 11);
  // limb crossings land on the limb
  const parallel = runs.find(r => Math.abs(r[0].y - Math.sin(30 * GLOBE_DEG)) < 1e-9);
  assert.ok(parallel);
  const end = parallel[parallel.length - 1];
  near(Math.hypot(end.x, end.y, end.z), 1, 1e-12);
  near(end.z, 0, 1e-9);
});

test('graticule step changes the line count', () => {
  const a = graticule(30, { lat: 0, lon: 0 }), b = graticule(15, { lat: 0, lon: 0 });
  assert.ok(a.length < b.length);
  assert.equal(a.length, 7 + 5);
});

test('an equatorial orbit seen from lat 0 is a horizontal line', () => {
  const v = { lat: 0, lon: 20 };
  const o = orbitPath({ incDeg: 0, raanDeg: 0, altKm: 637.1 }, v, 360);
  near(o.radius, 1.1, 1e-12);
  const all = [...o.front, ...o.back].flat();
  assert.ok(all.length >= 360);
  for (const p of all) near(p.y, 0, 1e-12);
  const xs = all.map(p => p.x);
  near(Math.max(...xs), 1.1, 1e-6); near(Math.min(...xs), -1.1, 1e-6);
  // the far half is hidden only where it is behind the disc (|x| < 1)
  for (const run of o.back) for (const p of run) { assert.ok(p.z <= 1e-9); assert.ok(Math.abs(p.x) <= 1 + 1e-9); }
  for (const run of o.front) for (const p of run) assert.ok(p.z >= -1e-9 || Math.abs(p.x) >= 1 - 1e-9);
  assert.equal(o.front.length, 1, 'front side is one joined run');
  assert.equal(o.back.length, 1);
});

test('an inclined orbit reaches |lat| = inc and no more', () => {
  for (const inc of [28.5, 51.6, 97]) {
    const o = orbitPath({ incDeg: inc, raanDeg: 40, altKm: 0 }, { lat: 0, lon: 0 }, 720);
    const v = { lat: 0, lon: 0 };
    let maxLat = 0;
    for (const p of [...o.front, ...o.back].flat()) {
      // on a zero-altitude ring every point is on the sphere; read its latitude back from the basis
      const B = globeBasis(v);
      const zBody = p.x * B.e[2] + p.y * B.n[2] + p.z * B.f[2];
      maxLat = Math.max(maxLat, Math.abs(Math.asin(Math.max(-1, Math.min(1, zBody))) / GLOBE_DEG));
    }
    const expect = inc > 90 ? 180 - inc : inc;
    near(maxLat, expect, 0.01, `inc ${inc}`);
  }
});

test('orbit back runs are behind the disc, front runs are not', () => {
  const o = orbitPath({ incDeg: 55, raanDeg: 0, altKm: 300 }, { lat: 10, lon: 20 }, 360);
  assert.ok(o.front.length >= 1 && o.back.length >= 1);
  for (const run of o.back) for (const p of run) {
    assert.ok(p.z < 0 && p.x * p.x + p.y * p.y < 1, 'hidden point');
  }
  for (const run of o.front) for (const p of run) {
    assert.ok(!(p.z < 0 && p.x * p.x + p.y * p.y < 1), 'shown point');
  }
  // the runs join up: every run end has a neighbouring run start (closed ring)
  const runs = [...o.front, ...o.back];
  for (const r of runs) {
    const end = r[r.length - 1];
    const d = Math.min(...runs.map(s => Math.hypot(s[0].x - end.x, s[0].y - end.y)));
    assert.ok(d < 1e-6, `gap ${d}`);
  }
});

test('a high orbit seen face-on is fully in front', () => {
  // polar view, equatorial ring at 1.5 radii: every point lies outside the disc, so nothing is hidden
  const o = orbitPath({ incDeg: 0, raanDeg: 0, altKm: 6371 * 0.5 }, { lat: 90, lon: 0 }, 90);
  assert.equal(o.back.length, 0);
  assert.equal(o.front.length, 1);
  for (const p of o.front[0]) near(Math.hypot(p.x, p.y), 1.5, 1e-12);
});

test('nearestSite picks the closest visible site within maxDist', () => {
  const sites = [
    { id: 'a', lat: 0, lon: 0 }, { id: 'b', lat: 10, lon: 10 }, { id: 'c', lat: 0, lon: 180 }, { id: 'd', lat: -20, lon: -5 },
  ];
  const v = { lat: 0, lon: 0 };
  assert.equal(nearestSite(0, 0, sites, v).site.id, 'a');
  const pb = project(10, 10, v);
  const hit = nearestSite(pb.x + 0.01, pb.y, sites, v, 0.05);
  assert.equal(hit.site.id, 'b'); near(hit.dist, 0.01, 1e-12);
  assert.equal(nearestSite(0.9, 0.9, sites, v, 0.05), null);
  // the antipodal site is never hit even when its projection is at the centre
  assert.equal(nearestSite(0, 0, [sites[2]], v), null);
  assert.equal(nearestSite(0, 0, [], v), null);
});
