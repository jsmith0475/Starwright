// Self-consistent n-body initial conditions from Starwright's body table: convention C1 of the n-body spec.
//
//  1. GM(b) = d.gm if given, else surfaceG * radius^2 (as Body does).
//  2. subtreeGM(b) = GM(b) + sum over b's children of subtreeGM(child).
//  3. A body's orbital elements describe its SUBTREE BARYCENTRE relative to its parent's BODY CENTRE, with
//     mu = GM(parent) + subtreeGM(b), mean anomaly M = M0 + n t, n = sqrt(mu / a^3). Siblings are each placed
//     relative to the parent's centre and do not see each other.
//  4. Placed recursively from the root: a body's centre = its subtree barycentre
//     - sum over children c of subtreeGM(c) * rel(c) / subtreeGM(b), and a child's subtree barycentre = centre + rel(c).
//  5. Everything is shifted so the barycentre of the whole system is at rest at the origin.
//
// Elements -> state uses the game's own conversion, Orbit.fromElements(...).stateAt(t) from js/core/orbit.js
// (i, lan, argp in degrees, M0 in radians, standard Z-up perifocal basis mapped (x, y, z) -> (x, z, -y) into the
// Y-up game frame), so frames and angle conventions are exactly the game's. Only the mu differs from the game's
// rails, which use mu = GM(parent) alone.
import { Orbit } from '../orbit.js';
import { NBody } from './integrator.js';

const TAU = Math.PI * 2;

function gmOf(d) {
  if (d.gm !== undefined) return d.gm;
  if (d.surfaceG !== undefined && d.radius !== undefined) return d.surfaceG * d.radius * d.radius;
  throw new Error(`systemFromDefs: body '${d.id}' has neither gm nor surfaceG + radius`);
}

function elementsOf(d) {
  const o = d.orbit;
  if (!o) return null;
  if (Array.isArray(o)) { const [a, e, i, lan, argp, M0] = o; return { a, e, i, lan, argp, M0 }; }
  return { a: o.a, e: o.e || 0, i: o.i || 0, lan: o.lan || 0, argp: o.argp || 0, M0: o.M0 || 0 };
}

/**
 * Core of C1 on a generic node list. Each node: { id, parent (id or null), gm, a, orbitFor(mu) -> Orbit }.
 * Returns { ids, parents, gms, state, periods, t }.
 */
function build(nodes, t) {
  const n = nodes.length;
  const index = new Map(nodes.map((d, k) => [d.id, k]));
  const parents = new Int32Array(n).fill(-1);
  const children = nodes.map(() => []);
  let root = -1;
  nodes.forEach((d, k) => {
    if (d.parent === null || d.parent === undefined) {
      if (root >= 0) throw new Error(`systemFromDefs: two roots ('${nodes[root].id}', '${d.id}')`);
      root = k;
      return;
    }
    const p = index.get(d.parent);
    if (p === undefined) throw new Error(`systemFromDefs: '${d.id}' has unknown parent '${d.parent}'`);
    parents[k] = p;
    children[p].push(k);
  });
  if (root < 0) throw new Error('systemFromDefs: no root body');
  const gms = Float64Array.from(nodes, d => d.gm);

  // 2. subtree GMs (post-order)
  const sub = new Float64Array(n);
  const subOf = k => { let s = gms[k]; for (const c of children[k]) s += subOf(c); return (sub[k] = s); };
  subOf(root);

  // 3. relative states of subtree barycentres, and the period table
  const rel = new Float64Array(6 * n);
  const periods = [];
  for (let k = 0; k < n; k++) {
    const p = parents[k];
    if (p < 0) continue;
    const mu = gms[p] + sub[k];
    const o = nodes[k].orbitFor(mu);
    const { r, v } = o.stateAt(t);
    rel[6 * k] = r.x; rel[6 * k + 1] = r.y; rel[6 * k + 2] = r.z;
    rel[6 * k + 3] = v.x; rel[6 * k + 4] = v.y; rel[6 * k + 5] = v.z;
    const a = nodes[k].a;
    const railsPeriod = TAU * Math.sqrt(a * a * a / gms[p]);
    const c1Period = TAU * Math.sqrt(a * a * a / mu);
    periods.push({ id: nodes[k].id, railsPeriod, c1Period, relDiff: (c1Period - railsPeriod) / railsPeriod });
  }

  // 4. place recursively: bary = subtree barycentre state of the current node
  const state = new Float64Array(6 * n);
  const place = (k, bary) => {
    const ctr = bary.slice();
    for (const c of children[k]) {
      const f = sub[c] / sub[k];
      for (let q = 0; q < 6; q++) ctr[q] -= f * rel[6 * c + q];
    }
    for (let q = 0; q < 6; q++) state[6 * k + q] = ctr[q];
    for (const c of children[k]) {
      const b = new Array(6);
      for (let q = 0; q < 6; q++) b[q] = ctr[q] + rel[6 * c + q];
      place(c, b);
    }
  };
  place(root, [0, 0, 0, 0, 0, 0]);

  // 5. barycentre at rest at the origin (removes round-off of the placement)
  return { ids: nodes.map(d => d.id), parents, gms, state: NBody.toBarycentric(gms, state), periods, t };
}

/**
 * C1 initial conditions from DEFS-like plain data: [{ id, parent, gm | surfaceG + radius, orbit }], orbit being
 * [a, e, i°, lan°, argp°, M0 rad] (as in bodies.js) or { a, e, i, lan, argp, M0 }. Bodies with parent null/undefined
 * form the root (exactly one). Returns { ids, parents, gms, state, periods: [{ id, railsPeriod, c1Period, relDiff }], t }.
 */
export function systemFromDefs(defs, t = 0) {
  const nodes = defs.map(d => {
    const el = elementsOf(d);
    if (d.parent && !el) throw new Error(`systemFromDefs: '${d.id}' has a parent but no orbit`);
    return {
      id: d.id, parent: d.parent ?? null, gm: gmOf(d), a: el ? el.a : 0,
      orbitFor: mu => Orbit.fromElements(el, mu, 0),
    };
  });
  return build(nodes, t);
}

/**
 * C1 initial conditions from the game's built SYSTEM (js/core/bodies.js). Each Body's rails Orbit (built by
 * Orbit.fromElements with the parent's GM) is re-used with mu = GM(parent) + subtreeGM(b): the orbit's shape,
 * orientation and M0 do not depend on mu (fromElements builds them without it), only the mean motion does.
 */
export function systemFromGame(SYSTEM, t = 0) {
  const nodes = SYSTEM.bodies.map(b => ({
    id: b.id, parent: b.parent ? b.parent.id : null, gm: b.gm, a: b.orbit ? b.orbit.a : 0,
    orbitFor: mu => Orbit.fromJSON({ ...b.orbit.toJSON(), gm: mu }),
  }));
  return build(nodes, t);
}
