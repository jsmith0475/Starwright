// Gravity models: the acceleration a vessel feels, in the frame of the body it is near. Pure simulation (no DOM).
//
// Contract (docs/ENGINE_SEAMS.md):
//   gm(body)                          the body's gravitational parameter, m³/s²
//   centralFactor(body, R)            -gm / R³, so that the central pull at position p (|p| = R) is p * centralFactor.
//                                     Written so that callers keep their exact floating-point arithmetic.
//   perturbs                          true when perturbation() can be non-zero; callers skip it when false
//   perturbation(body, pos, t, out)   any acceleration beyond the central pull, in the body's non-rotating frame
//                                     (third-body tides in an n-body model). Returns out.
import { Vector3 } from '../lib/three.module.min.js';

/** One body pulls: the vessel's current body, as a point mass. Starwright's model since the first release. */
export class CentralGravity {
  constructor() { this.kind = 'central'; this.perturbs = false; }

  gm(body) { return body.gm; }

  centralFactor(body, R) { return -body.gm / (R * R * R); }

  perturbation(body, pos, t, out = new Vector3()) { return out.set(0, 0, 0); }
}

export const CENTRAL_GRAVITY = new CentralGravity();

/** The gravity model a body's system uses (central gravity for a body built outside any system). */
export function gravityFor(body) {
  const s = body.system;
  return s && s.gravity ? s.gravity : CENTRAL_GRAVITY;
}
