// The stock Helion system as data: every body's definition and the layout of the home world's sites.
// Pure data (no DOM, no game code): js/core/bodies.js builds the live system from it (buildSystem), and
// js/core/sites.js builds the sites. A different system is another object of the same shape.

// Verda's sea surface sits 3 m below the datum (the pad altitude), so the base is a low coastal plain.
export const VERDA_SEA = -3;

// orbit: [a, e, i°, lan°, argp°, M0]; atmo: [height, scale, rho0]; relief: [min, max] terrain height (m);
// ring: [inner, outer] in body radii. The eight bodies of the first release keep their numbers exactly.
export const DEFS = [
  { id: 'helion', name: 'Helion', type: 'star', parent: null, radius: 2.2e8, gm: 1.2e18, rotPeriod: 432000,
    color: 0xffd76a, seed: 101, sciMult: 11, spaceBorder: 1e9,
    blurb: 'The system\'s star. Everything else is in orbit around it.' },
  { id: 'sear', name: 'Sear', type: 'planet', parent: 'helion', radius: 1.5e5, surfaceG: 2.0, rotPeriod: 'tidal',
    orbit: [3.4e9, 0.06, 3.5, 20, 40, 0.7], color: 0xd9541a, seed: 111, sciMult: 8, spaceBorder: 4e4, relief: [-6000, 6500],
    blurb: 'Tidally locked and half molten: a lava sea under permanent noon, frozen slag on the far side.' },
  { id: 'cindra', name: 'Cindra', type: 'planet', parent: 'helion', radius: 2.5e5, surfaceG: 2.8, rotPeriod: 1.2e6,
    orbit: [6.2e9, 0.18, 6, 70, 15, 2.1], color: 0x5a3a28, seed: 202, sciMult: 7, spaceBorder: 6e4, relief: [-6000, 8000],
    blurb: 'A scorched, cratered cinder on an eccentric orbit.' },
  { id: 'murk', name: 'Murk', type: 'planet', parent: 'helion', radius: 5.4e5, surfaceG: 8.4, rotPeriod: 7.5e5,
    orbit: [9.9e9, 0.015, 2.2, 250, 0, 4.0], atmo: [110000, 6500, 60], airGas: 'co2', atmoColor: [0.95, 0.74, 0.42],
    color: 0xd8a55a, seed: 252, sciMult: 8, spaceBorder: 2.6e5, relief: [-2500, 12000],
    blurb: 'Fifty atmospheres of ochre cloud over shield volcanoes. Easy to land on, very hard to leave.' },
  { id: 'verda', name: 'Verda', type: 'planet', parent: 'helion', radius: 6.4e5, surfaceG: 9.6, rotPeriod: 19800,
    rot0: Math.PI,   // the launch site faces Helion (local noon) at t = 0
    orbit: [1.36e10, 0, 0, 0, 0, 0], atmo: [72000, 5800, 1.22], atmoColor: [0.42, 0.66, 1.0], oxygen: true, ocean: true,
    seaLevel: VERDA_SEA, color: 0x3f8fd0, seed: 303, sciMult: 1, spaceBorder: 2.5e5, relief: [-6000, 9000],
    blurb: 'Home. Oceans, green lowlands and the Starwright Flight Center.' },
  { id: 'pell', name: 'Pell', type: 'moon', parent: 'verda', radius: 2.1e5, surfaceG: 1.6, rotPeriod: 'tidal',
    orbit: [1.25e7, 0, 0, 0, 0, 1.7], color: 0x9a9a98, seed: 404, sciMult: 4, spaceBorder: 6e4, relief: [-7000, 7000],
    blurb: 'Verda\'s grey, cratered near moon: ashen seas and pale uplands.' },
  { id: 'ost', name: 'Ost', type: 'moon', parent: 'verda', radius: 7.0e4, surfaceG: 0.5, rotPeriod: 40000,
    orbit: [4.4e7, 0.08, 5.5, 40, 30, 0.5], color: 0xcfe6f5, seed: 505, sciMult: 5, spaceBorder: 3e4, relief: [-3500, 3500],
    blurb: 'A small, bright ice moon on an inclined orbit, split by blue rifts.' },
  { id: 'rusk', name: 'Rusk', type: 'planet', parent: 'helion', radius: 3.6e5, surfaceG: 3.2, rotPeriod: 24000,
    orbit: [2.05e10, 0.05, 1.5, 130, 60, 3.6], atmo: [45000, 6500, 0.25], airGas: 'co2', atmoColor: [0.86, 0.60, 0.42],
    color: 0xb5562f, seed: 606, sciMult: 6, spaceBorder: 1.4e5, relief: [-8000, 6500],
    blurb: 'A rust-red desert world: dunes, mesas, a maze of canyons and thin air.' },
  { id: 'dray', name: 'Dray', type: 'moon', parent: 'rusk', radius: 3.2e4, surfaceG: 0.22, rotPeriod: 'tidal',
    orbit: [5.5e6, 0.02, 1.0, 10, 0, 1.1], color: 0x7a686a, seed: 616, sciMult: 6.5, spaceBorder: 1.2e4, relief: [-5000, 4500],
    blurb: 'Rusk\'s lumpy, grooved moon. Gravity is so weak that a hard jump is a suborbital flight.' },
  { id: 'thal', name: 'Thal', type: 'planet', parent: 'helion', radius: 5.2e6, surfaceG: 8.5, rotPeriod: 36000,
    orbit: [6.8e10, 0.04, 1.2, 200, 10, 5.1], atmo: [400000, 40000, 3.0], airGas: 'h2he', atmoColor: [0.45, 0.75, 0.80], gas: true,
    color: 0x3fa3a0, seed: 707, sciMult: 9, spaceBorder: 2e6,
    blurb: 'A teal and violet gas giant with four very different moons.' },
  { id: 'tiv', name: 'Tiv', type: 'moon', parent: 'thal', radius: 4.0e5, surfaceG: 2.2, rotPeriod: 'tidal',
    orbit: [3.2e7, 0.01, 0.5, 0, 0, 2.4], color: 0xc9c84a, seed: 808, sciMult: 9, spaceBorder: 8e4, relief: [-5000, 7000],
    blurb: 'Sulfur plains, vent cones and brimstone lakes, kneaded by Thal\'s tides.' },
  { id: 'marn', name: 'Marn', type: 'moon', parent: 'thal', radius: 3.1e5, surfaceG: 2.9, rotPeriod: 'tidal',
    orbit: [9.0e7, 0.02, 1.8, 60, 0, 0.3], atmo: [38000, 5200, 0.85], atmoColor: [0.62, 0.70, 0.98], oxygen: true,
    color: 0x5d6a66, seed: 818, sciMult: 10, spaceBorder: 1.2e5, relief: [-4500, 8000],
    blurb: 'A cold moon with real air: lichen steppe, frozen mirror lakes, and enough oxygen for jet engines.' },
  { id: 'slate', name: 'Slate', type: 'moon', parent: 'thal', radius: 2.6e5, surfaceG: 1.5, rotPeriod: 'tidal',
    orbit: [2.3e8, 0.03, 3.0, 110, 0, 4.4], color: 0x3c424d, seed: 828, sciMult: 10, spaceBorder: 7e4, relief: [-9000, 8500],
    blurb: 'Dark and ancient: canyon chains and kilometre-high bright fault scarps.' },
  { id: 'nock', name: 'Nock', type: 'moon', parent: 'thal', radius: 8.5e3, surfaceG: 0.05, rotPeriod: 21000,
    orbit: [6.5e8, 0.28, 31, 280, 70, 2.0], color: 0x3a3536, seed: 838, sciMult: 10.5, spaceBorder: 6e3, relief: [-1500, 1500],
    blurb: 'A captured rock on a tilted, lopsided orbit. Docking is a better word than landing.' },
  { id: 'orrin', name: 'Orrin', type: 'planet', parent: 'helion', radius: 4.3e6, surfaceG: 7.2, rotPeriod: 41000,
    orbit: [1.3e11, 0.05, 2.4, 320, 80, 1.2], atmo: [350000, 36000, 2.2], airGas: 'h2he', atmoColor: [0.95, 0.84, 0.60], gas: true,
    ring: [1.45, 2.35], color: 0xd9b06a, seed: 909, sciMult: 11, spaceBorder: 1.8e6,
    blurb: 'An amber giant with bright rings, and an ocean moon hidden inside them.' },
  { id: 'brim', name: 'Brim', type: 'moon', parent: 'orrin', radius: 2.4e5, surfaceG: 1.35, rotPeriod: 'tidal',
    orbit: [2.6e7, 0.01, 0.3, 0, 0, 5.0], ocean: true, color: 0xd7e3ea, seed: 919, sciMult: 12, spaceBorder: 6e4, relief: [-600, 1500],
    blurb: 'A cracked shell of ice over a deep ocean. Dark water shows through the open leads.' },
  { id: 'quell', name: 'Quell', type: 'planet', parent: 'helion', radius: 1.4e5, surfaceG: 0.75, rotSync: 'nym',
    orbit: [2.3e11, 0.21, 12, 95, 110, 2.9], color: 0xd8b8a6, seed: 1010, sciMult: 14, spaceBorder: 5e4, relief: [-5000, 7000],
    blurb: 'A far, tilted dwarf world with a pale glacier the size of a continent.' },
  { id: 'nym', name: 'Nym', type: 'moon', parent: 'quell', radius: 5.5e4, surfaceG: 0.2, rotPeriod: 'tidal',
    orbit: [3.2e6, 0, 0, 0, 0, 0.9], color: 0x808086, seed: 1020, sciMult: 14, spaceBorder: 2e4, relief: [-7500, 5000],
    blurb: 'Quell\'s companion. The two keep the same faces turned to each other forever.' },
  { id: 'wend', name: 'Wend', type: 'planet', parent: 'helion', radius: 6.5e3, surfaceG: 0.03, rotPeriod: 14000, comet: true,
    orbit: [4.4e10, 0.70, 24, 300, 40, 0.4], color: 0x2a2928, seed: 1111, sciMult: 13, spaceBorder: 5e3, relief: [-1500, 1500],
    blurb: 'The wanderer: a two-lobed comet that dives past Verda\'s orbit and swings out beyond Thal.' },
];

/**
 * The catch tower and its launch mount (js/core/tower.js; drawn by js/render/tower.js). It stands in the open ground
 * north-west of the launch pad. Five-eighths of the real one: 146 m × 5/8.
 *   east, north   where the mount is, metres from the launch pad
 *   height        of the tower; `offset`: the tower's axis stands this far west of the mount's
 *   mount         height of the launch mount's table above the ground (the stack stands on it)
 *   hang          clearance between the mount and the base of a caught stage
 *   window        the arms take a stage while its base is within this much above `hang`
 *   reach         how far from the mount's axis the arms can take one (they swing to meet it)
 *   maxSink, maxDrift (m/s), maxTilt (rad), maxRate (rad/s)   what they can hold
 */
export const TOWER = { east: -420, north: 260, height: 91, offset: 11, mount: 0, hang: 3, window: 0.3, reach: 2.5, maxSink: 5, maxDrift: 2, maxTilt: 0.14, maxRate: 0.25 };
/** The landing barge: metres east of the pad, deck size, compass heading of its long side, deck height above the sea. */
export const BARGE = { east: 40000, length: 80, width: 50, heading: 90, freeboard: 4 };

/**
 * The home world's sites, in metres from the launch pad (east, north), for js/core/sites.js (buildSites).
 *   pad       the launch pad, at body-fixed +X (lat 0, lon 0)
 *   runway    west threshold at (east, north), running `length` metres along `heading`; a vessel begins its roll at
 *             `startEast`; `centerEast` is the strip's middle.
 *             THESE NUMBERS ARE THE SPACE-CENTRE MODEL'S (js/render/basegfx.js: LAYOUT.runwayX = [−950, 1050],
 *             runwayZ = 850, runwayAnchor at x = −850): the strip is drawn there and nowhere else. Round 3: this record
 *             said −1500 / 1600 m, so anything placed from it (the demo's runway scene) stood on grass 650 m west of the
 *             drawn runway. tests/unit/runway_site.test.js holds the two together.
 *   landing   where a returning booster is told to land: open level ground 600 m north of the pad, clear of every
 *             building (BASE_LAYOUT puts them all south of it)
 *   barge     a steel deck anchored in the ocean east of the pad, under the launch path (`hull`: BARGE). It does not move.
 *   tower     the catch tower and its launch mount (`spec`: TOWER); `near` metres is how close counts as at the tower
 */
export const STOCK_SITES = {
  pad: { name: 'Starwright Flight Center' },
  runway: { east: -950, north: -850, heading: 90, length: 2000, width: 56, name: 'Flight Center Runway', startEast: -850, centerEast: 50 },
  landing: { east: 0, north: 600, name: 'Return Pad', radius: 45 },
  barge: { north: 0, name: 'Patient Tide', hull: BARGE },
  tower: { name: 'Catch Tower', near: 400, spec: TOWER },
};

/** The stock system: Helion and its worlds, with the Flight Center on Verda. */
export const STOCK_SYSTEM = { star: 'helion', home: 'verda', bodies: DEFS, sites: STOCK_SITES };
