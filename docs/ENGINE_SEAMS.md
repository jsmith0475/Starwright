# Engine seams: room for n-body gravity

Roadmap item 7 (flying in n-body gravity) needs four things in the engine to be replaceable: where the
bodies are, what pulls on a vessel, how a vessel on rails is moved, and what the system is made of. Until
this change each was written into the code. Now each sits behind a small provider, and the providers that
ship reproduce Starwright's original model exactly. Nothing a player sees changes.

**Proof that nothing moved.** `tests/tools/flight_digest.mjs` flies every stock design for 400 s and hashes
every vessel's state every 5 s. Its output is byte-identical before and after (17 designs), and so is the
fleet report (`tests/tools/fleet_report.mjs`). A warp through about 20 sphere-of-influence crossings of two
vessels was also compared byte for byte. The unit suite and the fast independent verification pass.

## The four seams

### 1. The system as data (`js/core/systemdata.js`, `js/core/sites.js`)

- `systemdata.js` holds the body table (`DEFS`), the launch-site layout (`STOCK_SITES`), `TOWER`, `BARGE` and
  `VERDA_SEA`, as plain data with no imports. `STOCK_SYSTEM = { star, home, bodies, sites }`.
- `sites.js`: `buildSites(home, siteData)` places the pad, runway, return pad, barge (with its deck) and catch
  tower on the home world. Each site is optional, so a system without them can be built.
- `bodies.js`: `buildSystem(data = STOCK_SYSTEM, { ephemeris, gravity })` returns
  `{ bodies, byId, star, home, launchSite, sites, ephemeris, gravity }` and sets `body.system` on every body.
  `SYSTEM = buildSystem()` is still the one stock system the game uses.
- A body definition may name its procedural surface with `surface: '<id>'`; a missing surface is an error
  that names the body.
- `TOWER` and `BARGE` can still be imported from `bodies.js`.

### 2. Ephemeris provider (`js/core/ephemeris.js`)

Where every body is at time t. A provider has, for a Body and a time t in seconds, with `out` a Vector3 that
is filled and returned:

| Method | Meaning |
| --- | --- |
| `posAt(body, t, out)`, `velAt(body, t, out)` | relative to the body's parent (zero for the star) |
| `globalPosAt(body, t, out)`, `globalVelAt(body, t, out)` | in the system's inertial frame |

`ConicEphemeris` is the original model: every body on its fixed Kepler orbit, the star at the origin. The
contract promises only an inertial frame, so a barycentric table is allowed: **code must take differences
of global positions and never assume the star sits at zero.** `Body.posAt` and the other three are
one-line delegates to `body.ephemeris`.

### 3. Gravity model (`js/core/gravity.js`)

What pulls on a vessel, in the non-rotating frame of the body it is near.

| Member | Meaning |
| --- | --- |
| `gm(body)` | gravitational parameter, m³/s² |
| `centralFactor(body, R)` | `-gm / R³`: the central pull at position p is p × this. Written so callers keep their exact arithmetic |
| `perturbs` | true when `perturbation` can be non-zero; callers skip it otherwise |
| `perturbation(body, pos, t, out)` | any further acceleration, such as third-body tides |

`CentralGravity` is the original model (`perturbs` false). `gravityFor(body)` gives the model of the body's
system. `vessel.js` uses it in the kick-drift-kick step of powered and atmospheric flight, in the parachute
solver, and for local gravity in ground contact and lift-off. A perturbing model adds its term at the start
and the end position of each step's two half-kicks.

Still on `body.gm` on purpose: read-outs (g-force, terminal speed, apsides), the parachute opening gate, and
conic orbits built for display. Guidance code in `booster.js`, `entry.js` and `autopilot.js` has its own
small predictors on `-gm/r³`; those move when n-body flight needs them.

### 4. Trajectory provider (`js/core/trajectory_provider.js`)

How a vessel on rails (time warp, background vessels) is predicted and moved. `World` holds
`this.trajectory` (`new World({ trajectory })` to replace it; saves load with the default).

| Method | Meaning |
| --- | --- |
| `predict(vessel, t0)` | `{ tEnd, endType, nextBody, validUntil }` for the current patch |
| `stateAt(vessel, t, pos, vel)` | the vessel's state at t on that patch |
| `crossing(vessel, patch)` | `{ body, pos, vel, orbit }` in the new body's frame at a sphere-of-influence crossing |

`ConicTrajectory` is the original patched-conic model.

## Known conic-only code (for the n-body flight step)

These still assume closed-form conics and are the work of flying in n-body, not of this change:

- Entering rails builds `vessel.orbit` with `Orbit.fromState`; an n-body provider will need an `enter` hook.
- `Vessel.getOrbit()`, situation, apsides, and saving a rails vessel's `orbit`.
- Maneuver planners in `autopilot.js` (`predictPatches`, `applyManeuver`, `closestApproach`), and
  `shipreturn.js`.
- The map's drawn paths and node previews (`js/ui/mapview.js`).
- `trajectory.js` itself: patch search, sphere-of-influence checks, frame changes.

## Tests

- `tests/unit/seams_system.test.js` (8): the data-built system equals the stock one body by body at six
  times; sites and decks equal; a two-body custom system builds; a stub ephemeris is what bodies call.
- `tests/unit/seams_gravity.test.js` (3): explicit central gravity is bit-identical to the default for a
  powered flight and for a parachute descent; a stub perturbation changes a coasting vessel's velocity by a·t.
- `tests/unit/seams_trajectory.test.js` (3): a spy provider is used for prediction, states and crossings
  during warp; the same warp ends bit-identical with the default and the spy.
