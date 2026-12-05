# N-body core

Design note for roadmap item 7, first phase. The core lives in `js/core/nbody/`. It is not yet used by flight,
the map or time warp: those still run on patched conics. This phase builds the integrator, the starting
states, the ephemeris baker and its reader, and the checks that prove them. The checks run as group 6 of
`npm run verify`.

## What is in it

| File | What it does |
| --- | --- |
| `js/core/nbody/integrator.js` | `NBody`: every body pulls on every other, test particles (gm = 0) for ships. Fixed-step symmetric compositions of the kick-drift-kick leapfrog: `leapfrog` (order 2), `yoshida4`, `yoshida6` (default), `yoshida8`. Positions, velocities and time use compensated summation. `energy()`, `angularMomentum()`, `linearMomentum()`, `barycentre()` |
| `js/core/nbody/initial.js` | Starting states from the body table under convention C1 (below): `systemFromGame(SYSTEM, t)` and `systemFromDefs(defs, t)` |
| `js/core/nbody/ephemeris.js` | `bakeEphemeris(sys, { t0, t1, h, sampleDt })` and `EphemerisTable` with `posAt`, `velAt` (relative to the parent) and `globalPosAt`, `globalVelAt` (barycentric). Quintic Hermite interpolation from stored positions and velocities, with accelerations rebuilt from positions. JSON round trip is exact |
| `tools/bake_ephemeris.mjs` | Bakes Starwright's own system for N years and prints time, size and drift |
| `tools/horizons_fetch.mjs` | Regenerates the JPL Horizons fixture (needs access to ssd.jpl.nasa.gov) |
| `tests/unit/nbody.test.js` | 18 unit tests |
| `tests/verify/ref_nbody.mjs` | The independent reference: an adaptive 15th-order Gauss-Radau integrator (IAS15 form), its own starting states, conserved quantities, Lagrange points and Jacobi constant. Imports nothing from `js/core` |
| `tests/verify/checks_ephemeris.mjs` | Verification group 6: the game against the reference, and against JPL Horizons |

The table reader takes a body id, an index or a Body object, and writes into an `out` vector when one is
given, so it can stand behind the ephemeris-provider seam (`docs/ENGINE_SEAMS.md`, pull request 55).

## Convention C1: self-consistent starting states

Today's rails give each moon the period of a massless particle around its planet. In real gravity a pair
orbits with the sum of both masses, so a moon's period is shorter: Pell's by 0.89 % and Nym's by 2.0 %.
The n-body core keeps each orbit's size and shape from the body table and fixes the period:

1. subtreeGM(b) is the body's own GM plus its moons'.
2. A body's elements describe its subtree's barycentre relative to the parent's centre, with
   mu = GM(parent) + subtreeGM(body).
3. A planet's centre is placed so that the planet and its moons have that barycentre.
4. The whole system is moved so its barycentre is at rest at the origin.

Siblings do not see each other while the states are built; they do from the first step on.

## Choices and why

- **Fixed-step symplectic, not adaptive.** A symmetric symplectic step keeps energy bounded for centuries
  (measured 6e-14 over 100 years) and is exactly reversible in exact arithmetic. It is also the step that
  phase E3 needs for time warp. The reference uses the opposite kind of method on purpose.
- **Step 360 s, yoshida6.** About 1/200 of the fastest moon's period (Brim, 72,174 s). 0.9 s of computer
  time per simulated year for the whole system on the cloud test machine.
- **Table every 1800 s.** Read-back is good to 1 to 2 cm on the fastest moons. That costs 16 MB per
  simulated year, so a century cannot ship as one file: bake on the fly, or store moons relative to their
  planets at a fine spacing and planets coarsely (not built).
- **Barycentric coordinates.** Simple and exact for momentum, but a coordinate of 2e11 m carries only
  about 3e-5 m of resolution, which limits century-long moon phases (below).

## Measured limits

All figures are from the checks or the unit tests, cloud machine, December 2026.

| Quantity | Measured |
| --- | --- |
| Integration error, whole system, 1 year, vs the reference | moons 5.4 m worst (Brim), planets 8 mm |
| Self-estimated error at 100 years (step halving) | worst moons 0.3 to 0.7 km, Pell 3.6 m, planets under 0.5 m |
| Energy, 100 years, h = 720 s | 6e-14 relative; angular momentum 3e-16 |
| Forward one year then back | 0.26 to 1.03 m on the fastest moon, from rounding, no trend with step size (see below) |
| Real Solar System vs JPL Horizons | 9e-7 rad after 1 year, 9e-6 rad after 10 years, 2e-4 rad after 50 years (Mercury) |
| Moon about Earth vs Horizons | 26 km after 2 years, 178 km after 10, 1,682 km after 100 |

What the Horizons comparison leaves out, and so what those errors contain: general relativity (Mercury's
perihelion moves 43 arcseconds a century), the asteroids and the Kuiper belt (their pull is why the 11 bodies'
mass-weighted centre sits 115 km from Horizons' barycentre), the shapes of Earth and Moon and the tides, and the
moons of the outer planets (each planet is its system's barycentre). Those causes have not been separated one
from another yet. Inside the game's own system the integrator agrees with the reference to millimetres on
planets; the larger Horizons differences are the model, not the arithmetic.

**Reversal over a year.** Running the whole system a year forward and back returns the fastest moon to within
0.26 to 1.03 m, depending on the step size, with no trend: 0.42, 0.26, 0.44, 0.41, 1.03, 0.71, 0.44 and 0.28 m at
steps of 120 to 900 s. Any truncation part of a sixth-order method's reversal error would shrink at least as h^6
as the step shrinks; this does not, so it is rounding noise sheared along fast orbits. For scale, moving every
starting coordinate by one unit in the last place moves the fastest moon by 0.43 m after a year.

The check first used a 1 m bound, set without a derivation, and failed at 1.03 m. Jerry chose (5 December 2026)
to replace it with a bound derived from rounding. Group 6d now measures D1, the divergence after the span from a
one-ulp change of every starting coordinate, and bounds the return error by D1 * sqrt(2N) for N steps each way:
182 m for a year. That bound is loose. The check that would catch a real asymmetry is the second one: the slope of
log(return error) against log(step) over eight step sizes must stay under 2 (measured 0.05; truncation would give
6 or more). A first design of that slope check, five step sizes and a bound of 0.5, sat at one standard error of
the noise and failed at 0.58; it was redesigned with more step sizes, as described in the check's comment. The unit
tests keep the tight form: 200 steps out and back return every coordinate to within 8 units in the last place.

## Not done in this phase

- The map overlay of the true path beside the conic one, and flying in n-body: phase E3, after the seams.
- The body table itself is unchanged: rails still use the old periods. C1 applies only inside the n-body core.
- Hierarchical (Jacobi) coordinates, which would lift the round-off floor on moons over a century.
- Nothing here was checked in the real game on a Mac: there is nothing to see in the game yet.
