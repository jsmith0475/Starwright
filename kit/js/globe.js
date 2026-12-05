// Screen kit: globe math. Pure functions, no DOM, so the Node unit tests import it directly.
// Orthographic view of a unit sphere, a lat/lon graticule, circular orbit rings and a site hit test.
//
// Conventions
//   Angles in and out are degrees. Latitude is north positive, clamped to -90..90. Longitude is east positive,
//   wrapped to -180..180 (180 maps to -180).
//   Body frame: X points at lat 0 lon 0, Y at lat 0 lon 90 E, Z at the north pole.
//   A view is { lat, lon, zoom }: the point (lat, lon) faces the viewer at the centre of the disc. zoom is carried
//   for the renderer only; every x, y here is in globe radii (the disc has radius 1 whatever the zoom), x right
//   (east at the centre), y up (north at the centre), z toward the viewer (z >= 0 is the near side).
//   An orbit is a circle of radius 1 + altKm / earthRadiusKm in the same body frame (the planet's turning is
//   ignored), set by inclination incDeg and the longitude of its ascending node raanDeg.
//
// Exports
//   GLOBE_DEG                       radians per degree
//   clampLat(lat) / wrapLon(lon)    keep angles in range
//   normView(view)                  -> { lat, lon, zoom } clamped, wrapped, zoom defaulted to 1
//   globeBasis(view)                -> { e, n, f } screen axes (east, north, forward) as body-frame unit vectors
//   project(lat, lon, view)         -> { x, y, z, visible }
//   unproject(x, y, view)           -> { lat, lon } or null when (x, y) is off the disc
//   graticule(stepDeg, view, sampleDeg = 2)  -> [run], run = [{ x, y, z }], near side only, split at the limb
//   orbitPath(orbit, view, samples = 180)    -> { front: [run], back: [run], radius }
//   nearestSite(x, y, sites, view, maxDist)  -> { site, dist } or null (near-side sites only)

export const GLOBE_DEG = Math.PI / 180;

export function clampLat(lat) { return Math.max(-90, Math.min(90, Number(lat) || 0)); }
export function wrapLon(lon) {
  let l = ((Number(lon) || 0) + 180) % 360;
  if (l < 0) l += 360;
  return l - 180;
}
export function normView(view) {
  const v = view || {};
  const zoom = Number.isFinite(v.zoom) && v.zoom > 0 ? v.zoom : 1;
  return { lat: clampLat(v.lat), lon: wrapLon(v.lon), zoom };
}

function globeVec(lat, lon) {
  const a = lat * GLOBE_DEG, b = lon * GLOBE_DEG, c = Math.cos(a);
  return [c * Math.cos(b), c * Math.sin(b), Math.sin(a)];
}
function globeDot(p, q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; }

export function globeBasis(view) {
  const v = normView(view);
  const a = v.lat * GLOBE_DEG, b = v.lon * GLOBE_DEG;
  const sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b);
  return { e: [-sb, cb, 0], n: [-sa * cb, -sa * sb, ca], f: [ca * cb, ca * sb, sa] };
}
function globeToScreen(p, B) { return { x: globeDot(p, B.e), y: globeDot(p, B.n), z: globeDot(p, B.f) }; }

export function project(lat, lon, view) {
  const s = globeToScreen(globeVec(clampLat(lat), wrapLon(lon)), globeBasis(view));
  s.visible = s.z >= -1e-12;
  return s;
}

export function unproject(x, y, view) {
  const r2 = x * x + y * y;
  if (!(r2 <= 1 + 1e-12)) return null;
  const z = Math.sqrt(Math.max(0, 1 - r2));
  const B = globeBasis(view);
  const p = [0, 1, 2].map(i => x * B.e[i] + y * B.n[i] + z * B.f[i]);
  const lat = Math.asin(Math.max(-1, Math.min(1, p[2]))) / GLOBE_DEG;
  const lon = Math.abs(p[0]) < 1e-15 && Math.abs(p[1]) < 1e-15 ? 0 : Math.atan2(p[1], p[0]) / GLOBE_DEG;
  return { lat, lon: wrapLon(lon) };
}

// Sample at(t) for t in [t0, t1] in n steps and split into runs where vis(point) holds. Where visibility flips,
// the crossing is found by bisection and its point ends one run and starts the next, so runs meet exactly.
function globeRuns(at, vis, t0, t1, n) {
  const shown = [], hidden = [];
  const startVis = vis(at(t0));
  let prevT = t0, prevVis = startVis, run = [at(t0)];
  for (let i = 1; i <= n; i++) {
    const t = t0 + (t1 - t0) * i / n, p = at(t), pv = vis(p);
    if (pv !== prevVis) {
      // lo keeps the old side, hi the new one; each run ends or starts on its own side of the crossing
      let lo = prevT, hi = t;
      for (let k = 0; k < 48; k++) { const m = (lo + hi) / 2; if (vis(at(m)) === prevVis) lo = m; else hi = m; }
      run.push(at(lo));
      (prevVis ? shown : hidden).push(run);
      run = [at(hi)];
    }
    run.push(p);
    prevT = t; prevVis = pv;
  }
  if (run.length > 1) (prevVis ? shown : hidden).push(run);
  return { shown, hidden, startVis };
}

export function graticule(stepDeg, view, sampleDeg = 2) {
  const step = Math.max(1, Number(stepDeg) || 15);
  const B = globeBasis(view);
  const near = p => p.z >= 0;
  const out = [];
  const lons = [];
  for (let lon = -180; lon < 180 - 1e-9; lon += step) lons.push(lon);
  for (const lon of lons) {
    const at = lat => globeToScreen(globeVec(lat, lon), B);
    out.push(...globeRuns(at, near, -90, 90, Math.ceil(180 / sampleDeg)).shown);
  }
  for (let lat = -90 + step; lat < 90 - 1e-9; lat += step) {
    const at = lon => globeToScreen(globeVec(lat, lon), B);
    out.push(...globeRuns(at, near, -180, 180, Math.ceil(360 / sampleDeg)).shown);
  }
  return out.filter(r => r.length > 1);
}

export function orbitPath(orbit, view, samples = 180) {
  const o = orbit || {};
  const R = o.earthRadiusKm || 6371;
  const radius = 1 + (Number(o.altKm) || 0) / R;
  const i = (Number(o.incDeg) || 0) * GLOBE_DEG, W = (Number(o.raanDeg) || 0) * GLOBE_DEG;
  const ci = Math.cos(i), si = Math.sin(i), cW = Math.cos(W), sW = Math.sin(W);
  const B = globeBasis(view);
  const at = u => {
    const cu = Math.cos(u), su = Math.sin(u);
    const p = [radius * (cW * cu - sW * su * ci), radius * (sW * cu + cW * su * ci), radius * su * si];
    return globeToScreen(p, B);
  };
  const front = p => !(p.z < 0 && p.x * p.x + p.y * p.y < 1);
  const { shown, hidden, startVis } = globeRuns(at, front, 0, 2 * Math.PI, Math.max(8, samples | 0));
  // the ring is closed: the run through u = 0 was cut in two, so join its end back onto its start
  const list = startVis ? shown : hidden;
  if (list.length > 1) list[0] = list.pop().concat(list[0].slice(1));
  return { front: shown, back: hidden, radius };
}

export function nearestSite(x, y, sites, view, maxDist = Infinity) {
  let best = null;
  for (const s of sites || []) {
    const p = project(s.lat, s.lon, view);
    if (!p.visible) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= maxDist && (!best || d < best.dist)) best = { site: s, dist: d };
  }
  return best;
}
