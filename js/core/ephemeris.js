// Ephemeris providers: where every body is at time t. Pure simulation (no DOM).
//
// Contract (docs/ENGINE_SEAMS.md). A provider answers, for a Body object and a time t in seconds:
//   posAt(body, t, out)        position relative to the body's parent, metres (zero for a body with no parent)
//   velAt(body, t, out)        velocity relative to the body's parent, m/s
//   globalPosAt(body, t, out)  position in the system's inertial frame
//   globalVelAt(body, t, out)  velocity in the system's inertial frame
// `out` is a Vector3 and is returned. The conic provider puts the star at the origin of the inertial frame, but the
// contract does not promise that: a provider may use the barycentre. Callers take differences and never assume the
// star sits at zero.
import { Vector3 } from '../lib/three.module.min.js';

/** Every body on its fixed Kepler orbit about its parent (Starwright's model since the first release). */
export class ConicEphemeris {
  constructor() { this.kind = 'conic'; }

  posAt(body, t, out = new Vector3()) {
    return body.orbit ? body.orbit.posAt(t, out) : out.set(0, 0, 0);
  }

  velAt(body, t, out = new Vector3()) {
    return body.orbit ? body.orbit.velAt(t, out) : out.set(0, 0, 0);
  }

  globalPosAt(body, t, out = new Vector3()) {
    let x = 0, y = 0, z = 0;
    for (let b = body; b && b.orbit; b = b.parent) {
      b.orbit.posAt(t, out);
      x += out.x; y += out.y; z += out.z;
    }
    return out.set(x, y, z);
  }

  globalVelAt(body, t, out = new Vector3()) {
    let x = 0, y = 0, z = 0;
    for (let b = body; b && b.orbit; b = b.parent) {
      b.orbit.velAt(t, out);
      x += out.x; y += out.y; z += out.z;
    }
    return out.set(x, y, z);
  }
}

export const CONIC_EPHEMERIS = new ConicEphemeris();
