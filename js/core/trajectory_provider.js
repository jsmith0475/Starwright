// Trajectory providers: how a vessel on rails (time warp, background vessels) is predicted and moved. Pure
// simulation (no DOM).
//
// Contract. The World asks its provider, for a rails vessel `vessel` (its body, orbit, pos, vel):
//   predict(vessel, t0)          what ends the vessel's current patch, from time t0:
//                                { tEnd (Infinity if nothing), endType: null|'exit'|'enter'|'atmo'|'impact',
//                                  nextBody, validUntil (the prediction is made again from here when nothing ends
//                                  the patch; Infinity if it never needs to be) }
//   stateAt(vessel, t, pos, vel) fills pos/vel (Vector3, in the vessel's body frame) at time t on the current patch
//   crossing(vessel, p)          for a patch `p` from predict() that ends in 'exit' or 'enter': the vessel's state just
//                                across the boundary, in the new body's frame: { body, pos, vel, orbit }. The World
//                                takes body, pos and vel, and stores `orbit` as the vessel's orbit for the new patch.
// The World never moves a rails vessel any other way, so a provider that integrates (n-body) can replace this one.
import { Orbit } from './orbit.js';
import { predictPatches, toParentFrame, toChildFrame } from './trajectory.js';

/** Patched conics: a Kepler orbit about one body at a time, switched at sphere-of-influence boundaries.
 *  Starwright's original model. */
export class ConicTrajectory {
  constructor() { this.kind = 'conic'; }

  predict(vessel, t0) {
    const p = predictPatches(vessel.orbit, vessel.body, t0, 1)[0];
    // a patch that nothing ends has only been searched for encounters up to `searchedUntil` (one revolution of
    // a closed orbit): the prediction is good until then, and is made again from there
    let validUntil = Infinity;
    if (!p.endType && p.searchedUntil < Infinity) validUntil = Math.max(p.searchedUntil, t0 + 1e-3);
    return { tEnd: p.tEnd, endType: p.endType, nextBody: p.nextBody, validUntil };
  }

  stateAt(vessel, t, pos, vel) {
    vessel.orbit._state(t, pos, vel);
  }

  crossing(vessel, p) {
    const s = vessel.orbit.stateAt(p.tEnd);
    const nx = p.endType === 'exit' ? toParentFrame(vessel.body, s.r, s.v, p.tEnd) : toChildFrame(p.nextBody, s.r, s.v, p.tEnd);
    return { body: nx.body, pos: nx.pos, vel: nx.vel, orbit: Orbit.fromState(nx.pos, nx.vel, nx.body.gm, p.tEnd) };
  }
}

export const CONIC_TRAJECTORY = new ConicTrajectory();
