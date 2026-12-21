// Starwright part catalog. PURE DATA - no DOM, no three.js. Shared contract for all modules.
// Units: mass in tonnes (dry), resources: fuel/solid/mono in kg, elec in charge units (EC), ablator in kg.
// Dimensions in metres. h = height along the part's vertical axis, r = radius (rTop/rBottom for tapered parts).
// Radial parts: rw = radial extent (outward), h = vertical extent, t = tangential thickness.
// thrust in kN, isp in seconds, torque in kN*m, cost in funds.
export const G0 = 9.80665;
export const SIZES = { S: 0.3125, M: 0.625, L: 1.25, XL: 1.875, XXL: 2.8125 };
//
// Second-pass fields (see docs/SECOND_PASS.md for the contract, docs/PARTS_TECH.md for tech ids and extras):
//   wing: { area, control: false|'pitch'|'roll'|'yaw'|'auto', sweep? }   on shape 'wing' | 'elevon' | 'tailfin'
//         (radial; rw = span outward, h = root chord along the stack axis, t = thickness)
//   wheel: { radius, drive, brake, steer, maxSpeed, elecUse, retract? }  on shape 'wheel'
//   engine.type: 'liquid' | 'solid' | 'ion' (res xenon + engine.elecUse) | 'nuclear' | 'jet' (engine.jet = { maxAlt, maxMach })
//   res.xenon (kg); light: { range }; shapes 'fuselage', 'cockpit', 'intake', 'rover_body', 'ladder', 'light'
// Cosmetic / optional extras (physics may ignore them; listed in docs/PARTS_TECH.md):
//   variant: string            mesh style hint, read only by js/render/partmesh.js
//   solar.fixed: true          a panel that needs no deploying; antenna.range (m); rcs.linear: true (one nozzle)
//   generator: { rate, fuelUse? }   EC/s made continuously (isotope cell) or while burning fuel kg/s (fuel cell)
//   airbrake: { area }         extra drag area in m² while deployed
//   multi: { count, radius }   engine mounts drawn under a multi-coupler (it attaches like a plain adapter)
// Round-2 additions:
//   capPhi: degrees            the bottom face is a spherical cap of this half-angle (heat shields and tapered
//                              capsules default to 25; 0 = flat). Used above the speed of sound (js/core/aero.js).
//   comY: metres               the part's centre of mass sits this far along its own axis from its centre (negative =
//                              toward the bottom node). Capsules carry it so they float and fall blunt end first.
//                              Craft.centerOfMass() honours it; vessel.js should too (see the assembly hand-back).
//   lab: { rate, mult, elecUse }   science lab: processing rate (× TUNING.LAB_RATE), bonus multiplier, EC/s while working
//   attach.surface on wings and tail fins (WING): surface parts may mount on them
//   shape 'pylon' (attach.outer without a decoupler): a fixed hardpoint; a stack part (a jet, a pod, a tank) mounts
//   on its outer face exactly like a booster on a radial clamp, shares fuel with the craft and never separates.
// Methane and oxygen (docs/SHEARWATER.md):
//   res.jet, res.ox (kg)        jet fuel and oxidiser, in tanks of their own. The Petrel dual-cycle engine burns jet fuel
//                              alone while it breathes air, and both ('jetox', PROP_MIX) as a rocket; the two may sit in
//                              different tanks (POOLED_MIX). No other engine uses them.
//   res.lox, res.ch4 (kg)      two real liquids. An engine with engine.prop: 'methalox' burns them together in the
//                              proportion PROP_MIX.methalox (3.6 to 1 by mass) and stops when either runs out.
//   engine.rings: [{ n, thrust (kN, vacuum, EACH engine), ispVac, ispAtm, gimbal }]   a cluster drawn bell by bell
//   engine.modes: [{ name, rings: [ring indices lit] }]   which rings burn; mode 0 is every ring, and engine.thrust,
//                              ispVac, ispAtm and gimbal are the totals of mode 0 so nothing else needs to know.
//   joint: 2                   end rings this many times as strong as a plain part's (structure.js)
//   decoupler.hot: true        a hot-staging ring: it lets go of the stage above and stays on the stage below
//   shape 'flap' (flap: { area, where: 'fore' | 'aft' })   a body flap: a plate hinged along the hull that folds toward the lee side (vessel.js, TUNING.FLAP_*)
// Interstage trusses (not a catalog part; see the helpers at the bottom of this file and Craft.interstages()):
//   whatever is stacked on the nozzle end of a rocket engine is joined to the engine's mount ring by an open
//   lattice ring that surrounds the engine, so the load runs rim to rim and never through the bell. The truss
//   belongs to the part under the engine (usually a separator), weighs INTERSTAGE.kgPerM2 of its wall and leaves
//   with that part when the stack splits.

export const CATEGORIES = [
  { id: 'command', name: 'Command' },
  { id: 'tanks', name: 'Tanks' },
  { id: 'engines', name: 'Engines' },
  { id: 'structure', name: 'Structure' },
  { id: 'aero', name: 'Aero' },
  { id: 'wings', name: 'Wings' },
  { id: 'ground', name: 'Ground' },
  { id: 'utility', name: 'Utility' },
  { id: 'science', name: 'Science' },
];

const STACK = { stack: true, radial: false, surface: true, outer: false };
const RADIAL = { stack: false, radial: true, surface: false, outer: false };
const TOP = { stack: true, radial: false, surface: false, outer: false };
const RADIAL_DEC = { stack: false, radial: true, surface: false, outer: true };
// Wings and tail fins are surface parts that other surface parts can mount on (elevons on the trailing edge,
// landing gear and pylons underneath).
const WING = { stack: false, radial: true, surface: true, outer: false };
const NOSE_DRAG = { top: 0.12, bottom: 0.9, side: 0.4 };
const TAPER_DRAG = { top: 0.3, bottom: 0.9, side: 0.5 };
const CAPSULE_DRAG = { top: 0.35, bottom: 0.9, side: 0.5 };
const SHIELD_DRAG = { top: 0.9, bottom: 1.0, side: 0.5 };
const DOCK_DRAG = { top: 0.7, bottom: 0.9, side: 0.5 };

const defs = [
  // ---------- Command ----------
  { id: 'pod_acorn', name: 'Acorn Capsule', cat: 'command', tech: 'start', cost: 600, mass: 0.8, size: 'M',
    shape: 'capsule', h: 1.1, r: 0.625, rTop: 0.32, rBottom: 0.625, attach: STACK,
    command: 'crew', crew: 1, torque: 5, res: { mono: 10, elec: 50 }, tolerance: 14, maxTemp: 2000,
    drag: { top: 0.35, bottom: 0.9, side: 0.5 }, experiment: 'crew_report', comY: -0.27,
    desc: 'A snug one-seat capsule. Smells faintly of toast.' },
  { id: 'pod_hearth', name: 'Hearth Command Module', cat: 'command', tech: 'command2', cost: 3800, mass: 4.0, size: 'L',
    shape: 'capsule', h: 2.0, r: 1.25, rTop: 0.625, rBottom: 1.25, attach: STACK,
    command: 'crew', crew: 3, torque: 15, res: { mono: 30, elec: 150 }, tolerance: 14, maxTemp: 2200,
    drag: { top: 0.35, bottom: 0.9, side: 0.5 }, experiment: 'crew_report', comY: -0.48,
    desc: 'Room for three and a card table.' },
  { id: 'probe_wisp', name: 'Wisp Probe Core', cat: 'command', tech: 'electrics', cost: 450, mass: 0.1, size: 'M',
    shape: 'probe', h: 0.35, r: 0.625, attach: STACK,
    command: 'probe', crew: 0, torque: 1.5, res: { elec: 30 }, elecDrain: 0.03, tolerance: 9, maxTemp: 1400,
    drag: { top: 0.9, bottom: 0.9, side: 0.5 },
    desc: 'Flies itself, as long as the battery holds.' },
  { id: 'probe_mote', name: 'Mote Probe Core', cat: 'command', tech: 'miniature', cost: 300, mass: 0.04, size: 'S',
    shape: 'probe', h: 0.25, r: 0.3125, attach: STACK,
    command: 'probe', crew: 0, torque: 0.4, res: { elec: 12 }, elecDrain: 0.02, tolerance: 9, maxTemp: 1400,
    drag: { top: 0.9, bottom: 0.9, side: 0.5 },
    desc: 'A very small brain for very small rockets.' },

  // ---------- Tanks ----------
  { id: 'tank_s50', name: 'Flask S-50', cat: 'tanks', tech: 'miniature', cost: 70, mass: 0.025, size: 'S',
    shape: 'tank', h: 0.6, r: 0.3125, attach: STACK, res: { fuel: 200 }, tolerance: 6, maxTemp: 1300,
    desc: 'Pocket-sized propellant flask.' },
  { id: 'tank_m100', name: 'Canister M-100', cat: 'tanks', tech: 'basic_rocketry', cost: 150, mass: 0.0625, size: 'M',
    shape: 'tank', h: 0.94, r: 0.625, attach: STACK, res: { fuel: 500 }, tolerance: 6, maxTemp: 1300,
    desc: 'Half a tonne of go-juice.' },
  { id: 'tank_m200', name: 'Canister M-200', cat: 'tanks', tech: 'basic_rocketry', cost: 275, mass: 0.125, size: 'M',
    shape: 'tank', h: 1.875, r: 0.625, attach: STACK, res: { fuel: 1000 }, tolerance: 6, maxTemp: 1300,
    desc: 'The dependable middle child of the Canister family.' },
  { id: 'tank_m400', name: 'Canister M-400', cat: 'tanks', tech: 'basic_rocketry', cost: 500, mass: 0.25, size: 'M',
    shape: 'tank', h: 3.75, r: 0.625, attach: STACK, res: { fuel: 2000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Two tonnes of propellant in a tidy tube.' },
  { id: 'tank_m800', name: 'Canister M-800', cat: 'tanks', tech: 'propulsion', cost: 800, mass: 0.5, size: 'M',
    shape: 'tank', h: 7.5, r: 0.625, attach: STACK, res: { fuel: 4000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Tall. Very tall.' },
  // jet fuel and oxidiser, each in its own canister (for the Petrel; other engines burn propellant from the Canisters)
  { id: 'tank_jet_m200', name: 'Jet Fuel Canister J-200', cat: 'tanks', tech: 'aviation', cost: 300, mass: 0.125, size: 'M',
    shape: 'tank', h: 1.875, r: 0.625, attach: STACK, res: { jet: 1000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Jet fuel only. The Petrel burns it alone while it breathes air, and with oxidiser as a rocket.' },
  { id: 'tank_ox_m200', name: 'Oxidiser Canister X-200', cat: 'tanks', tech: 'supersonic_flight', cost: 320, mass: 0.125, size: 'M',
    shape: 'tank', h: 1.875, r: 0.625, attach: STACK, res: { ox: 1000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Oxidiser for the Petrel in rocket mode: 2.3 kg of it for every kg of jet fuel.' },
  { id: 'tank_ox_m400', name: 'Oxidiser Canister X-400', cat: 'tanks', tech: 'supersonic_flight', cost: 580, mass: 0.25, size: 'M',
    shape: 'tank', h: 3.75, r: 0.625, attach: STACK, res: { ox: 2000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Two tonnes of oxidiser for a long climb out of the air on rocket power.' },
  { id: 'tank_l1600', name: 'Drum L-1600', cat: 'tanks', tech: 'heavy', cost: 1550, mass: 1.0, size: 'L',
    shape: 'tank', h: 3.75, r: 1.25, attach: STACK, res: { fuel: 8000 }, tolerance: 6, maxTemp: 1300,
    desc: 'A big drum for big ambitions.' },
  { id: 'tank_l3200', name: 'Drum L-3200', cat: 'tanks', tech: 'heavy', cost: 3000, mass: 2.0, size: 'L',
    shape: 'tank', h: 7.5, r: 1.25, attach: STACK, res: { fuel: 16000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Sixteen tonnes of propellant. Handle politely.' },
  { id: 'tank_mono', name: 'Huff Tank M', cat: 'tanks', tech: 'command2', cost: 330, mass: 0.08, size: 'M',
    shape: 'monotank', h: 0.5, r: 0.625, attach: STACK, res: { mono: 240 }, tolerance: 8, maxTemp: 1300,
    desc: 'Monopropellant for Huff thrusters.' },

  // ---------- Engines ----------
  { id: 'eng_moth', name: 'Moth Micro Engine', cat: 'engines', tech: 'miniature', cost: 240, mass: 0.08, size: 'S',
    shape: 'engine', h: 0.5, r: 0.3125, attach: STACK,
    engine: { type: 'liquid', thrust: 18, ispVac: 310, ispAtm: 120, gimbal: 2 }, tolerance: 7, maxTemp: 1700,
    desc: 'Tiny, eager, and happiest in vacuum.' },
  { id: 'eng_sparrow', name: 'Sparrow Vacuum Engine', cat: 'engines', tech: 'propulsion', cost: 420, mass: 0.5, size: 'M',
    shape: 'engine', h: 0.9, r: 0.625, attach: STACK,
    engine: { type: 'liquid', thrust: 65, ispVac: 340, ispAtm: 90, gimbal: 3 }, tolerance: 7, maxTemp: 1700,
    desc: 'Efficient upper-stage engine. Wheezes badly at sea level.' },
  { id: 'eng_goshawk', name: 'Goshawk Lifter Engine', cat: 'engines', tech: 'basic_rocketry', cost: 880, mass: 1.3, size: 'M',
    shape: 'engine', h: 1.4, r: 0.625, attach: STACK,
    engine: { type: 'liquid', thrust: 220, ispVac: 305, ispAtm: 265, gimbal: 3.5 }, tolerance: 7, maxTemp: 1700,
    desc: 'The workhorse first-stage engine. Steers by swivelling its bell.' },
  { id: 'eng_condor', name: 'Condor Heavy Engine', cat: 'engines', tech: 'heavy', cost: 4200, mass: 5.0, size: 'L',
    shape: 'engine', h: 2.4, r: 1.25, attach: STACK,
    engine: { type: 'liquid', thrust: 1100, ispVac: 315, ispAtm: 285, gimbal: 2 }, tolerance: 7, maxTemp: 1700,
    desc: 'Lifts practically anything. Announces it loudly.' },
  { id: 'eng_lantern', name: 'Lantern Thermal Engine', cat: 'engines', tech: 'advanced_propulsion', cost: 9000, mass: 3.0, size: 'M',
    shape: 'engine', h: 3.0, r: 0.625, attach: STACK,
    engine: { type: 'liquid', thrust: 60, ispVac: 800, ispAtm: 185, gimbal: 0 }, tolerance: 7, maxTemp: 2200,
    desc: 'Glows gently. Extremely efficient deep-space engine.' },
  { id: 'srb_ember', name: 'Ember Solid Booster', cat: 'engines', tech: 'start', cost: 220, mass: 0.45, size: 'M',
    shape: 'srb', h: 2.6, r: 0.625, attach: STACK, res: { solid: 3400 },
    engine: { type: 'solid', thrust: 190, ispVac: 185, ispAtm: 165, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'Light it and hold on. Cannot be throttled or shut down.' },
  { id: 'srb_maul', name: 'Maul Solid Booster', cat: 'engines', tech: 'propulsion', cost: 480, mass: 0.75, size: 'M',
    shape: 'srb', h: 5.2, r: 0.625, attach: STACK, res: { solid: 7000 },
    engine: { type: 'solid', thrust: 290, ispVac: 195, ispAtm: 175, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'A longer, angrier booster.' },

  // ---------- Structure ----------
  { id: 'dec_m', name: 'Stack Separator M', cat: 'structure', tech: 'start', cost: 200, mass: 0.05, size: 'M',
    shape: 'decoupler', h: 0.2, r: 0.625, attach: STACK, decoupler: { force: 12 }, tolerance: 9, maxTemp: 1500,
    desc: 'Fires at both ends when staged: the two stages part, and the ring is thrown clear as a third piece. Under an engine it carries a lattice interstage around the bell.' },
  { id: 'dec_l', name: 'Stack Separator L', cat: 'structure', tech: 'heavy', cost: 420, mass: 0.2, size: 'L',
    shape: 'decoupler', h: 0.3, r: 1.25, attach: STACK, decoupler: { force: 30 }, tolerance: 9, maxTemp: 1500,
    desc: 'A wide separator for wide rockets.' },
  { id: 'dec_radial', name: 'Radial Release Clamp', cat: 'structure', tech: 'general_construction', cost: 300, mass: 0.04,
    shape: 'radialdec', h: 0.8, rw: 0.22, t: 0.3, attach: { stack: false, radial: true, surface: false, outer: true },
    decoupler: { force: 18 }, tolerance: 9, maxTemp: 1500,
    desc: 'Holds a booster to the side of the rocket, then lets go.' },
  { id: 'adapter_lm', name: 'Taper Adapter L-M', cat: 'structure', tech: 'heavy', cost: 300, mass: 0.2, size: 'L',
    shape: 'adapter', h: 1.2, r: 1.25, rTop: 0.625, rBottom: 1.25, attach: STACK, tolerance: 8, maxTemp: 1500,
    drag: { top: 0.3, bottom: 0.9, side: 0.5 },
    desc: 'Joins large parts to medium ones.' },
  { id: 'adapter_ms', name: 'Taper Adapter M-S', cat: 'structure', tech: 'miniature', cost: 120, mass: 0.05, size: 'M',
    shape: 'adapter', h: 0.6, r: 0.625, rTop: 0.3125, rBottom: 0.625, attach: STACK, tolerance: 8, maxTemp: 1500,
    drag: { top: 0.3, bottom: 0.9, side: 0.5 },
    desc: 'Joins medium parts to small ones.' },
  { id: 'legs', name: 'Lander Strut', cat: 'ground', tech: 'landing', cost: 340, mass: 0.05,
    shape: 'leg', h: 1.2, rw: 0.3, t: 0.2, attach: RADIAL, legs: { reach: 1.1, spread: 0.9, stroke: 0.32 }, tolerance: 14, maxTemp: 1500,
    desc: 'Folding landing leg. Toggle with G.' },

  // ---------- Aero ----------
  { id: 'nose_m', name: 'Aero Nose M', cat: 'aero', tech: 'basic_rocketry', cost: 180, mass: 0.04, size: 'M',
    shape: 'nose', h: 1.0, r: 0.625, rTop: 0.02, rBottom: 0.625, attach: { stack: true, radial: false, surface: false, outer: false },
    topOnly: true, tolerance: 8, maxTemp: 1900, drag: { top: 0.12, bottom: 0.9, side: 0.4 },
    desc: 'Pointy end goes up.' },
  { id: 'nose_l', name: 'Aero Nose L', cat: 'aero', tech: 'heavy', cost: 420, mass: 0.15, size: 'L',
    shape: 'nose', h: 1.8, r: 1.25, rTop: 0.02, rBottom: 1.25, attach: { stack: true, radial: false, surface: false, outer: false },
    topOnly: true, tolerance: 8, maxTemp: 1900, drag: { top: 0.12, bottom: 0.9, side: 0.4 },
    desc: 'A bigger pointy end.' },
  { id: 'fin', name: 'Tail Fin', cat: 'aero', tech: 'start', cost: 90, mass: 0.03,
    shape: 'fin', h: 1.0, rw: 0.8, t: 0.06, attach: RADIAL, fin: { area: 0.9, control: false }, tolerance: 6, maxTemp: 1500,
    desc: 'Keeps the pointy end pointed the right way.' },
  { id: 'fin_ctrl', name: 'Steering Vane', cat: 'aero', tech: 'stability', cost: 260, mass: 0.05,
    shape: 'fin', h: 0.9, rw: 0.7, t: 0.06, attach: RADIAL, fin: { area: 0.7, control: true }, tolerance: 6, maxTemp: 1500,
    desc: 'A fin that swivels to steer in atmosphere.' },
  { id: 'heatshield_m', name: 'Ablative Shield M', cat: 'aero', tech: 'survivability', cost: 300, mass: 0.1, size: 'M',
    shape: 'heatshield', h: 0.2, r: 0.65, attach: STACK, res: { ablator: 200 }, heatshield: true, tolerance: 9, maxTemp: 3400,
    drag: { top: 0.9, bottom: 1.0, side: 0.5 },
    desc: 'Chars so the capsule does not.' },
  { id: 'heatshield_l', name: 'Ablative Shield L', cat: 'aero', tech: 'command2', cost: 600, mass: 0.4, size: 'L',
    shape: 'heatshield', h: 0.3, r: 1.3, attach: STACK, res: { ablator: 800 }, heatshield: true, tolerance: 9, maxTemp: 3400,
    drag: { top: 0.9, bottom: 1.0, side: 0.5 },
    desc: 'A big shield for the Hearth module.' },

  // ---------- Utility ----------
  { id: 'chute', name: 'Canopy Parachute', cat: 'utility', tech: 'start', cost: 420, mass: 0.1, size: 'S',
    shape: 'chute', h: 0.3, r: 0.32, attach: { stack: true, radial: false, surface: false, outer: false }, topOnly: true,
    chute: { area: 420, semiArea: 12, fullAlt: 900, maxMach: 0.4, strength: 150, drogue: { area: 10, maxMach: 3, strength: 150, minPressure: 0.0002 } }, tolerance: 9, maxTemp: 1500,
    drag: { top: 0.4, bottom: 0.9, side: 0.4 },
    desc: 'Stack-top parachute. Opens fully near the ground.' },
  { id: 'chute_radial', name: 'Side Parachute', cat: 'utility', tech: 'landing', cost: 500, mass: 0.1,
    shape: 'chute_radial', h: 0.5, rw: 0.25, t: 0.35, attach: RADIAL,
    chute: { area: 380, semiArea: 10, fullAlt: 900, maxMach: 0.4, strength: 135, drogue: { area: 9, maxMach: 3, strength: 135, minPressure: 0.0002 } }, tolerance: 9, maxTemp: 1500,
    desc: 'A parachute that mounts on the side.' },
  { id: 'battery', name: 'Cell Pack M', cat: 'utility', tech: 'survivability', cost: 180, mass: 0.02, size: 'M',
    shape: 'battery', h: 0.2, r: 0.625, attach: STACK, res: { elec: 400 }, tolerance: 8, maxTemp: 1400,
    desc: 'Stores electric charge.' },
  { id: 'solar', name: 'Sunfoil Panel', cat: 'utility', tech: 'electrics', cost: 380, mass: 0.02,
    shape: 'solar', h: 0.6, rw: 0.12, t: 0.5, attach: RADIAL, solar: { rate: 1.6, span: 2.4 }, tolerance: 5, maxTemp: 1300,
    desc: 'Unfolds to make charge from sunlight. Toggle with U.' },
  { id: 'gyro', name: 'Gyro Ring M', cat: 'utility', tech: 'stability', cost: 600, mass: 0.1, size: 'M',
    shape: 'gyro', h: 0.25, r: 0.625, attach: STACK, torque: 15, tolerance: 9, maxTemp: 1500,
    desc: 'Reaction wheels for extra turning authority.' },
  { id: 'rcs', name: 'Huff Thruster Block', cat: 'utility', tech: 'command2', cost: 280, mass: 0.03,
    shape: 'rcs', h: 0.25, rw: 0.2, t: 0.25, attach: RADIAL, rcs: { thrust: 1.0, isp: 240 }, tolerance: 8, maxTemp: 1500,
    desc: 'Small thrusters for fine control. Toggle with R.' },
  { id: 'antenna', name: 'Whip Antenna', cat: 'utility', tech: 'electrics', cost: 300, mass: 0.005,
    shape: 'antenna', h: 1.2, rw: 0.08, t: 0.08, attach: RADIAL, antenna: { rate: 1 }, tolerance: 5, maxTemp: 1300,
    desc: 'Lets you transmit science home (at a discount).' },

  // ---------- Science ----------
  { id: 'sci_thermo', name: 'Thermal Probe', cat: 'science', tech: 'start', cost: 180, mass: 0.005,
    shape: 'sci_small', h: 0.25, rw: 0.12, t: 0.15, attach: RADIAL, experiment: 'temperature', tolerance: 6, maxTemp: 1300,
    desc: 'Measures how hot or cold it is out there.' },
  { id: 'sci_baro', name: 'Pressure Gauge', cat: 'science', tech: 'survivability', cost: 220, mass: 0.005,
    shape: 'sci_small', h: 0.25, rw: 0.12, t: 0.15, attach: RADIAL, experiment: 'pressure', tolerance: 6, maxTemp: 1300,
    desc: 'Measures how much air there is. Often: none.' },
  { id: 'sci_jar', name: 'Microbe Jar', cat: 'science', tech: 'landing', cost: 520, mass: 0.05,
    shape: 'sci_jar', h: 0.5, rw: 0.3, t: 0.3, attach: RADIAL, experiment: 'microbe', tolerance: 6, maxTemp: 1300,
    desc: 'Pond life, observed in unusual places.' },

  // ---------- Docking (round 2) ----------
  // A docking port works when one of its stack faces is exposed (top or bottom of a stack). `dock.size` must match.
  { id: 'dock_m', name: 'Latch Ring M', cat: 'utility', tech: 'command2', cost: 520, mass: 0.08, size: 'M',
    shape: 'dock', h: 0.3, r: 0.625, attach: STACK, dock: { size: 'M' }, tolerance: 9, maxTemp: 1700,
    drag: { top: 0.7, bottom: 0.9, side: 0.5 },
    desc: 'Docking port. Line up two rings nose to nose, drift in gently, and they latch.' },
  { id: 'dock_s', name: 'Latch Ring S', cat: 'utility', tech: 'miniature', cost: 340, mass: 0.03, size: 'S',
    shape: 'dock', h: 0.2, r: 0.3125, attach: STACK, dock: { size: 'S' }, tolerance: 9, maxTemp: 1700,
    drag: { top: 0.7, bottom: 0.9, side: 0.5 },
    desc: 'A small docking port for capsule noses and probes.' },

  // =====================================================================================================
  // Second pass catalog. Everything above keeps its id and numbers (saves and tests depend on them).
  // =====================================================================================================

  // ---------- Command ----------
  { id: 'pod_thimble', name: 'Thimble Pod', cat: 'command', tech: 'miniature', cost: 420, mass: 0.35, size: 'S',
    shape: 'capsule', variant: 'thimble', h: 0.8, r: 0.3125, rTop: 0.2, rBottom: 0.3125, attach: STACK,
    command: 'crew', crew: 1, torque: 2, res: { mono: 5, elec: 30 }, tolerance: 12, maxTemp: 1900,
    drag: CAPSULE_DRAG, experiment: 'crew_report',
    desc: 'One Pip, knees up, elbows in. The view is excellent.' },
  { id: 'pod_burrow', name: 'Burrow Lander Cabin', cat: 'command', tech: 'landing', cost: 1500, mass: 1.2, size: 'M',
    shape: 'capsule', variant: 'can', h: 1.1, r: 0.625, rTop: 0.625, rBottom: 0.625, attach: STACK,
    command: 'crew', crew: 2, torque: 6, res: { mono: 20, elec: 80 }, tolerance: 10, maxTemp: 1500,
    desc: 'A thin-walled cabin for two. Wonderful on airless moons, unwise on the way home.' },
  { id: 'pod_homestead', name: 'Homestead Command Deck', cat: 'command', tech: 'very_heavy', cost: 9800, mass: 9.5, size: 'XL',
    shape: 'capsule', variant: 'deck', h: 2.6, r: 1.875, rTop: 1.25, rBottom: 1.875, attach: STACK,
    command: 'crew', crew: 5, torque: 35, res: { mono: 80, elec: 400 }, tolerance: 14, maxTemp: 2300,
    drag: CAPSULE_DRAG, experiment: 'crew_report',
    desc: 'Five seats, two decks and a kettle. The flagship of the fleet.' },
  { id: 'cockpit_swift', name: 'Swift Cockpit', cat: 'command', tech: 'aviation', cost: 1100, mass: 1.0, size: 'M',
    shape: 'cockpit', h: 1.9, r: 0.625, rTop: 0.3125, rBottom: 0.625, attach: STACK,
    command: 'crew', crew: 1, torque: 6, res: { mono: 8, elec: 60 }, tolerance: 20, maxTemp: 1800,
    drag: { top: 0.15, bottom: 0.9, side: 0.4 }, experiment: 'crew_report',
    desc: 'A pointed single-seat cockpit with a bubble canopy and a cup holder.' },
  { id: 'cockpit_gull', name: 'Gull Inline Cockpit', cat: 'command', tech: 'aviation', cost: 1600, mass: 1.6, size: 'M',
    shape: 'cockpit', variant: 'inline', h: 1.9, r: 0.625, rTop: 0.625, rBottom: 0.625, attach: STACK,
    command: 'crew', crew: 2, torque: 8, res: { mono: 12, elec: 80 }, tolerance: 20, maxTemp: 1800,
    experiment: 'crew_report',
    desc: 'Two seats in tandem under a long canopy. Fits anywhere along the fuselage.' },
  { id: 'cockpit_albatross', name: 'Albatross Flight Deck', cat: 'command', tech: 'supersonic_flight', cost: 4600, mass: 3.6, size: 'L',
    shape: 'cockpit', variant: 'deck', h: 3.2, r: 1.25, rTop: 0.625, rBottom: 1.25, attach: STACK,
    command: 'crew', crew: 4, torque: 18, res: { mono: 30, elec: 180 }, tolerance: 22, maxTemp: 2100,
    drag: { top: 0.15, bottom: 0.9, side: 0.4 }, experiment: 'crew_report',
    desc: 'A wide-body flight deck with a wraparound windscreen. Seats four.' },
  { id: 'probe_facet', name: 'Facet Probe Core', cat: 'command', tech: 'electrics', cost: 380, mass: 0.07, size: 'S',
    shape: 'probe', variant: 'octo', h: 0.32, r: 0.3125, attach: STACK,
    command: 'probe', crew: 0, torque: 0.6, res: { elec: 20 }, elecDrain: 0.025, tolerance: 9, maxTemp: 1400,
    desc: 'Eight gold-foiled sides, all of them the front.' },
  { id: 'probe_beacon', name: 'Beacon Guidance Ring L', cat: 'command', tech: 'heavy', cost: 1300, mass: 0.35, size: 'L',
    shape: 'probe', h: 0.4, r: 1.25, attach: STACK,
    command: 'probe', crew: 0, torque: 6, res: { elec: 80 }, elecDrain: 0.04, tolerance: 9, maxTemp: 1500,
    desc: 'A guidance ring that turns any large stack into its own pilot.' },
  { id: 'probe_keystone', name: 'Keystone Guidance Ring XL', cat: 'command', tech: 'very_heavy', cost: 2600, mass: 0.8, size: 'XL',
    shape: 'probe', h: 0.5, r: 1.875, attach: STACK,
    command: 'probe', crew: 0, torque: 14, res: { elec: 160 }, elecDrain: 0.05, tolerance: 9, maxTemp: 1500,
    desc: 'Brains for the very biggest boosters.' },
  { id: 'rover_trundle', name: 'Trundle Rover Chassis', cat: 'command', tech: 'ground_ops', cost: 900, mass: 0.22, size: 'M',
    shape: 'rover_body', h: 1.7, r: 0.625, attach: STACK,
    command: 'probe', crew: 0, torque: 1.2, res: { elec: 140 }, elecDrain: 0.03, tolerance: 14, maxTemp: 1400,
    drag: { top: 0.6, bottom: 0.6, side: 0.5 },
    desc: 'A flat, self-driving chassis. Add wheels, point at horizon.' },

  // ---------- Tanks ----------
  { id: 'tank_s100', name: 'Flask S-100', cat: 'tanks', tech: 'miniature', cost: 130, mass: 0.05, size: 'S',
    shape: 'tank', h: 1.2, r: 0.3125, attach: STACK, res: { fuel: 400 }, tolerance: 6, maxTemp: 1300,
    desc: 'Two flasks welded end to end and called a new product.' },
  { id: 'tank_s200', name: 'Flask S-200', cat: 'tanks', tech: 'fuel_systems', cost: 240, mass: 0.1, size: 'S',
    shape: 'tank', h: 2.4, r: 0.3125, attach: STACK, res: { fuel: 800 }, tolerance: 6, maxTemp: 1300,
    desc: 'A long thin drink of propellant.' },
  { id: 'tank_l800', name: 'Drum L-800', cat: 'tanks', tech: 'heavy', cost: 820, mass: 0.5, size: 'L',
    shape: 'tank', h: 1.875, r: 1.25, attach: STACK, res: { fuel: 4000 }, tolerance: 6, maxTemp: 1300,
    desc: 'A squat drum for upper stages and landers.' },
  { id: 'tank_xl1800', name: 'Silo XL-1800', cat: 'tanks', tech: 'very_heavy', cost: 1900, mass: 1.125, size: 'XL',
    shape: 'tank', h: 1.875, r: 1.875, attach: STACK, res: { fuel: 9000 }, tolerance: 6, maxTemp: 1300,
    desc: 'The short one. It is still wider than the launch director\'s office.' },
  { id: 'tank_xl3600', name: 'Silo XL-3600', cat: 'tanks', tech: 'very_heavy', cost: 3500, mass: 2.25, size: 'XL',
    shape: 'tank', h: 3.75, r: 1.875, attach: STACK, res: { fuel: 18000 }, tolerance: 6, maxTemp: 1300,
    desc: 'Eighteen tonnes of propellant in one enormous silo.' },
  { id: 'tank_xl7200', name: 'Silo XL-7200', cat: 'tanks', tech: 'very_heavy', cost: 6600, mass: 4.5, size: 'XL',
    shape: 'tank', h: 7.5, r: 1.875, attach: STACK, res: { fuel: 36000 }, tolerance: 6, maxTemp: 1300,
    desc: 'For when the mission plan says "all of it".' },
  { id: 'fus_m', name: 'Sleek Fuselage M', cat: 'tanks', tech: 'aviation', cost: 260, mass: 0.14, size: 'M',
    shape: 'fuselage', h: 1.875, r: 0.625, attach: STACK, res: { fuel: 800 }, tolerance: 20, maxTemp: 1700,
    desc: 'A crash-tolerant aircraft fuselage with a fuel bladder inside.' },
  { id: 'fus_m_long', name: 'Sleek Fuselage M Long', cat: 'tanks', tech: 'aviation', cost: 480, mass: 0.28, size: 'M',
    shape: 'fuselage', h: 3.75, r: 0.625, attach: STACK, res: { fuel: 1600 }, tolerance: 20, maxTemp: 1700,
    desc: 'More fuselage. More fuel. More aeroplane.' },
  { id: 'fus_m_hollow', name: 'Hollow Fuselage M', cat: 'tanks', tech: 'aviation', cost: 160, mass: 0.1, size: 'M',
    shape: 'fuselage', variant: 'hollow', h: 1.875, r: 0.625, attach: STACK, tolerance: 22, maxTemp: 1700,
    desc: 'A structural fuselage with nothing inside but echoes.' },
  { id: 'fus_tail', name: 'Tail Cone M', cat: 'tanks', tech: 'aviation', cost: 220, mass: 0.1, size: 'M',
    shape: 'fuselage', variant: 'tail', h: 2.2, r: 0.625, rTop: 0.625, rBottom: 0.3125, attach: STACK,
    res: { fuel: 300 }, tolerance: 20, maxTemp: 1700, drag: { top: 0.9, bottom: 0.2, side: 0.4 },
    desc: 'Tapers the back of a fuselage down to a tidy point. Holds a little fuel.' },
  { id: 'fus_l', name: 'Wide Fuselage L', cat: 'tanks', tech: 'supersonic_flight', cost: 1500, mass: 0.9, size: 'L',
    shape: 'fuselage', h: 3.75, r: 1.25, attach: STACK, res: { fuel: 6400 }, tolerance: 22, maxTemp: 2000,
    desc: 'A wide-body fuselage section for serious spaceplanes.' },
  { id: 'fus_shoulder', name: 'Shoulder Fuselage L-M', cat: 'tanks', tech: 'supersonic_flight', cost: 700, mass: 0.4, size: 'L',
    shape: 'fuselage', variant: 'shoulder', h: 2.2, r: 1.25, rTop: 0.625, rBottom: 1.25, attach: STACK,
    res: { fuel: 2000 }, tolerance: 22, maxTemp: 2000, drag: TAPER_DRAG,
    desc: 'Blends a medium nose into a wide body, with fuel in the gap.' },
  { id: 'xen_s', name: 'Whisper Xenon Flask S', cat: 'tanks', tech: 'ion_propulsion', cost: 900, mass: 0.02, size: 'S',
    shape: 'xenontank', h: 0.3, r: 0.3125, attach: STACK, res: { xenon: 80 }, tolerance: 6, maxTemp: 1300,
    desc: 'Eighty kilograms of very expensive, very quiet gas.' },
  { id: 'xen_m', name: 'Whisper Xenon Drum M', cat: 'tanks', tech: 'ion_propulsion', cost: 3600, mass: 0.09, size: 'M',
    shape: 'xenontank', h: 0.5, r: 0.625, attach: STACK, res: { xenon: 400 }, tolerance: 6, maxTemp: 1300,
    desc: 'Enough xenon to cross the system, eventually.' },
  { id: 'xen_radial', name: 'Whisper Xenon Bottle', cat: 'tanks', tech: 'ion_propulsion', cost: 500, mass: 0.01,
    shape: 'radialtank', variant: 'xenon', h: 0.5, rw: 0.24, t: 0.24, attach: RADIAL, res: { xenon: 40 }, tolerance: 6, maxTemp: 1300,
    desc: 'A side-mounted bottle of xenon for small probes.' },
  { id: 'mono_s', name: 'Huff Tank S', cat: 'tanks', tech: 'orbital_assembly', cost: 140, mass: 0.02, size: 'S',
    shape: 'monotank', h: 0.3, r: 0.3125, attach: STACK, res: { mono: 60 }, tolerance: 8, maxTemp: 1300,
    desc: 'A small ring of monopropellant.' },
  { id: 'mono_l', name: 'Huff Tank L', cat: 'tanks', tech: 'orbital_assembly', cost: 900, mass: 0.3, size: 'L',
    shape: 'monotank', h: 0.6, r: 1.25, attach: STACK, res: { mono: 900 }, tolerance: 8, maxTemp: 1300,
    desc: 'Monopropellant for stations and tugs.' },
  { id: 'mono_radial', name: 'Huff Sphere', cat: 'tanks', tech: 'fuel_systems', cost: 110, mass: 0.015,
    shape: 'radialtank', variant: 'sphere', h: 0.4, rw: 0.4, t: 0.4, attach: RADIAL, res: { mono: 40 }, tolerance: 8, maxTemp: 1300,
    desc: 'A little golden ball of monopropellant that bolts on anywhere.' },
  { id: 'rtank_saddle', name: 'Saddle Tank', cat: 'tanks', tech: 'fuel_systems', cost: 120, mass: 0.02,
    shape: 'radialtank', h: 0.9, rw: 0.36, t: 0.36, attach: RADIAL, res: { fuel: 150 }, tolerance: 6, maxTemp: 1300,
    desc: 'A slim side tank. Landers wear them in pairs.' },
  { id: 'rtank_pannier', name: 'Pannier Tank', cat: 'tanks', tech: 'fuel_systems', cost: 260, mass: 0.05,
    shape: 'radialtank', variant: 'capsule', h: 1.5, rw: 0.56, t: 0.56, attach: RADIAL, res: { fuel: 400 }, tolerance: 6, maxTemp: 1300,
    desc: 'A fat side tank with domed ends.' },

  // ---------- Engines ----------
  { id: 'eng_wren', name: 'Wren Booster Engine', cat: 'engines', tech: 'miniature', cost: 360, mass: 0.15, size: 'S',
    shape: 'engine', h: 0.7, r: 0.3125, attach: STACK,
    engine: { type: 'liquid', thrust: 45, ispVac: 295, ispAtm: 255, gimbal: 3 }, tolerance: 7, maxTemp: 1700,
    desc: 'A small lifter that thinks it is a big one.' },
  { id: 'eng_harrier', name: 'Harrier Sustainer Engine', cat: 'engines', tech: 'propulsion', cost: 1100, mass: 1.1, size: 'M',
    shape: 'engine', variant: 'sustainer', h: 1.5, r: 0.625, attach: STACK,
    engine: { type: 'liquid', thrust: 170, ispVac: 325, ispAtm: 270, gimbal: 4.5 }, tolerance: 7, maxTemp: 1700,
    desc: 'Burns from pad to orbit without complaint. Very wide gimbal.' },
  { id: 'eng_heron', name: 'Heron Spike Engine', cat: 'engines', tech: 'advanced_propulsion', cost: 3200, mass: 1.0, size: 'M',
    shape: 'engine', variant: 'spike', h: 0.9, r: 0.625, attach: STACK,
    engine: { type: 'liquid', thrust: 180, ispVac: 335, ispAtm: 320, gimbal: 0 }, tolerance: 7, maxTemp: 1900,
    desc: 'A spike instead of a bell: nearly as good at sea level as in vacuum. Does not steer.' },
  { id: 'eng_osprey', name: 'Osprey Vacuum Engine', cat: 'engines', tech: 'heavy', cost: 2600, mass: 1.9, size: 'L',
    shape: 'engine', variant: 'vacuum', h: 2.2, r: 1.25, attach: STACK,
    engine: { type: 'liquid', thrust: 300, ispVac: 350, ispAtm: 85, gimbal: 3 }, tolerance: 7, maxTemp: 1700,
    desc: 'A huge thin bell for large upper stages.' },
  { id: 'eng_buzzard', name: 'Buzzard Twin Engine', cat: 'engines', tech: 'heavy', cost: 3300, mass: 3.4, size: 'L',
    shape: 'engine', variant: 'twin', h: 1.9, r: 1.25, attach: STACK,
    engine: { type: 'liquid', thrust: 720, ispVac: 312, ispAtm: 288, gimbal: 3 }, tolerance: 7, maxTemp: 1700,
    desc: 'Two bells on one mount. Twice the noise for nearly the same paperwork.' },
  { id: 'eng_roc', name: 'Roc Colossus Engine', cat: 'engines', tech: 'very_heavy', cost: 12500, mass: 14.0, size: 'XL',
    shape: 'engine', h: 3.4, r: 1.875, attach: STACK,
    engine: { type: 'liquid', thrust: 3400, ispVac: 312, ispAtm: 290, gimbal: 2 }, tolerance: 7, maxTemp: 1700,
    desc: 'One bell the size of a house. Stand well back. Further.' },
  { id: 'eng_quintet', name: 'Quintet Cluster Engine', cat: 'engines', tech: 'very_heavy', cost: 16500, mass: 19.0, size: 'XL',
    shape: 'engine', variant: 'cluster', h: 2.6, r: 1.875, attach: STACK,
    engine: { type: 'liquid', thrust: 4800, ispVac: 306, ispAtm: 286, gimbal: 1.5 }, tolerance: 7, maxTemp: 1700,
    desc: 'Five Goshawk-class bells sharing one thrust plate.' },
  { id: 'eng_pelican', name: 'Pelican Vacuum Engine XL', cat: 'engines', tech: 'very_heavy', cost: 7800, mass: 4.5, size: 'XL',
    shape: 'engine', variant: 'vacuum', h: 3.0, r: 1.875, attach: STACK,
    engine: { type: 'liquid', thrust: 950, ispVac: 348, ispAtm: 90, gimbal: 2.5 }, tolerance: 7, maxTemp: 1700,
    desc: 'The upper-stage engine for departures to the far worlds.' },
  { id: 'eng_furnace', name: 'Furnace Atomic Engine', cat: 'engines', tech: 'nuclear_propulsion', cost: 22000, mass: 8.0, size: 'L',
    shape: 'engine', variant: 'nuclear', h: 3.6, r: 1.25, attach: STACK,
    engine: { type: 'nuclear', thrust: 190, ispVac: 880, ispAtm: 190, gimbal: 0 }, tolerance: 7, maxTemp: 2600,
    desc: 'A reactor with a nozzle. Heavy, slow to push, and astonishingly thrifty.' },
  { id: 'eng_whisper', name: 'Whisper Ion Drive', cat: 'engines', tech: 'ion_propulsion', cost: 6200, mass: 0.2, size: 'S',
    shape: 'engine', variant: 'ion', h: 0.4, r: 0.3125, attach: STACK,
    engine: { type: 'ion', thrust: 2, ispVac: 4200, ispAtm: 100, gimbal: 0, elecUse: 9 }, tolerance: 7, maxTemp: 1500,
    desc: 'Pushes about as hard as a sheet of paper. Never stops pushing. Needs xenon and a lot of charge.' },
  { id: 'eng_chorus', name: 'Chorus Ion Array', cat: 'engines', tech: 'ion_propulsion', cost: 16000, mass: 0.75, size: 'M',
    shape: 'engine', variant: 'ion', h: 0.5, r: 0.625, attach: STACK,
    engine: { type: 'ion', thrust: 7, ispVac: 4400, ispAtm: 100, gimbal: 0, elecUse: 30 }, tolerance: 7, maxTemp: 1500,
    desc: 'Four ion grids humming in harmony.' },
  { id: 'jet_midge', name: 'Midge Mini Jet', cat: 'engines', tech: 'aviation', cost: 450, mass: 0.25, size: 'S',
    shape: 'engine', variant: 'jet', h: 0.9, r: 0.3125, attach: STACK,
    engine: { type: 'jet', thrust: 22, ispVac: 5200, ispAtm: 5200, gimbal: 0, jet: { maxAlt: 10000, maxMach: 0.9 } },
    tolerance: 8, maxTemp: 1800,
    desc: 'A tiny turbojet for drones and impatient gliders.' },
  { id: 'jet_puffin', name: 'Puffin Turbofan', cat: 'engines', tech: 'aviation', cost: 1400, mass: 1.4, size: 'M',
    shape: 'engine', variant: 'jet', h: 1.9, r: 0.625, attach: STACK,
    engine: { type: 'jet', thrust: 120, ispVac: 6400, ispAtm: 6400, gimbal: 0, jet: { maxAlt: 13000, maxMach: 1.1 } },
    tolerance: 8, maxTemp: 1800,
    desc: 'A dependable air-breathing engine. Sips fuel, hates thin air.' },
  // dual-cycle: breathes air low down on jet fuel alone, then burns jet fuel with its own oxidiser, through the same
  // four bells. engine.* are the air-breathing figures (mode 0); modes[1] overrides them for the rocket (engineNow).
  { id: 'eng_petrel', name: 'Petrel Dual-Cycle Engine', cat: 'engines', tech: 'supersonic_flight', cost: 6000, mass: 2.0, size: 'M',
    shape: 'engine', variant: 'dualcycle', h: 2.6, r: 0.625, attach: STACK,
    engine: { type: 'jet', prop: 'jet', thrust: 180, ispVac: 3000, ispAtm: 3000, gimbal: 2, jet: { maxAlt: 28000, maxMach: 5 },
      modes: [{ name: 'Air-breathing' }, { name: 'Rocket', type: 'liquid', prop: 'jetox', thrust: 180, ispVac: 330, ispAtm: 280, gimbal: 2 }] },
    tolerance: 8, maxTemp: 2200,
    desc: 'Breathes air on jet fuel alone up to Mach 5, then carries on as a rocket on jet fuel and oxidiser, through the same four bells.' },
  { id: 'jet_shrike', name: 'Shrike Ramjet', cat: 'engines', tech: 'supersonic_flight', cost: 4800, mass: 1.9, size: 'M',
    shape: 'engine', variant: 'ramjet', h: 2.4, r: 0.625, attach: STACK,
    engine: { type: 'jet', thrust: 310, ispVac: 3400, ispAtm: 3400, gimbal: 1, jet: { maxAlt: 25000, maxMach: 3.4 } },
    tolerance: 8, maxTemp: 2200,
    desc: 'An afterburning high-speed jet. Thirsty, loud, and happiest above Mach 2.' },
  { id: 'eng_gnat', name: 'Gnat Radial Thruster', cat: 'engines', tech: 'fuel_systems', cost: 320, mass: 0.04,
    shape: 'radialengine', h: 0.45, rw: 0.3, t: 0.26, attach: RADIAL,
    engine: { type: 'liquid', thrust: 12, ispVac: 300, ispAtm: 230, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'A little engine that bolts to the side of things.' },
  { id: 'eng_hornet', name: 'Hornet Radial Engine', cat: 'engines', tech: 'landing', cost: 820, mass: 0.35,
    shape: 'radialengine', variant: 'pod', h: 1.0, rw: 0.55, t: 0.5, attach: RADIAL,
    engine: { type: 'liquid', thrust: 90, ispVac: 315, ispAtm: 265, gimbal: 5 }, tolerance: 7, maxTemp: 1700,
    desc: 'A side-mounted engine pod. Leaves the bottom of the lander free for legs.' },
  { id: 'srb_shove', name: 'Shove Separation Motor', cat: 'engines', tech: 'general_construction', cost: 90, mass: 0.01,
    shape: 'radialengine', variant: 'solid', h: 0.5, rw: 0.2, t: 0.18, attach: RADIAL, res: { solid: 8 },
    engine: { type: 'solid', thrust: 20, ispVac: 160, ispAtm: 120, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'One brief, firm push to send spent boosters on their way.' },
  { id: 'srb_flint', name: 'Flint Kick Motor', cat: 'engines', tech: 'miniature', cost: 110, mass: 0.05, size: 'S',
    shape: 'srb', h: 0.9, r: 0.3125, attach: STACK, res: { solid: 320 },
    engine: { type: 'solid', thrust: 26, ispVac: 200, ispAtm: 150, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'A small solid motor for the last shove of the trip.' },
  { id: 'srb_mallet', name: 'Mallet Solid Booster', cat: 'engines', tech: 'heavy', cost: 780, mass: 1.2, size: 'M',
    shape: 'srb', h: 7.8, r: 0.625, attach: STACK, res: { solid: 10800 },
    engine: { type: 'solid', thrust: 460, ispVac: 205, ispAtm: 180, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'The Maul, stretched. Subtlety was never the point.' },
  { id: 'srb_anvil', name: 'Anvil Solid Booster', cat: 'engines', tech: 'very_heavy', cost: 2400, mass: 4.2, size: 'L',
    shape: 'srb', h: 9.0, r: 1.25, attach: STACK, res: { solid: 36000 },
    engine: { type: 'solid', thrust: 1500, ispVac: 215, ispAtm: 190, gimbal: 0 }, tolerance: 7, maxTemp: 1700,
    desc: 'A segmented solid booster as wide as a Drum tank. Pads need repaving afterwards.' },

  // ---------- Structure ----------
  { id: 'dec_s', name: 'Stack Separator S', cat: 'structure', tech: 'miniature', cost: 130, mass: 0.015, size: 'S',
    shape: 'decoupler', h: 0.14, r: 0.3125, attach: STACK, decoupler: { force: 5 }, tolerance: 9, maxTemp: 1500,
    desc: 'A dainty separator for small stacks.' },
  { id: 'dec_xl', name: 'Stack Separator XL', cat: 'structure', tech: 'very_heavy', cost: 760, mass: 0.45, size: 'XL',
    shape: 'decoupler', h: 0.4, r: 1.875, attach: STACK, decoupler: { force: 60 }, tolerance: 9, maxTemp: 1500,
    desc: 'Parts company with the biggest stages there are.' },
  { id: 'sep_s', name: 'Blast Ring S', cat: 'structure', tech: 'advanced_construction', cost: 190, mass: 0.02, size: 'S',
    shape: 'decoupler', variant: 'ring', h: 0.1, r: 0.3125, attach: STACK, decoupler: { force: 12 }, tolerance: 9, maxTemp: 1500,
    desc: 'A thin separator with an outsized kick.' },
  { id: 'sep_m', name: 'Blast Ring M', cat: 'structure', tech: 'advanced_construction', cost: 300, mass: 0.06, size: 'M',
    shape: 'decoupler', variant: 'ring', h: 0.14, r: 0.625, attach: STACK, decoupler: { force: 30 }, tolerance: 9, maxTemp: 1500,
    desc: 'Flings stages apart with enthusiasm.' },
  { id: 'sep_l', name: 'Blast Ring L', cat: 'structure', tech: 'advanced_construction', cost: 600, mass: 0.22, size: 'L',
    shape: 'decoupler', variant: 'ring', h: 0.2, r: 1.25, attach: STACK, decoupler: { force: 75 }, tolerance: 9, maxTemp: 1500,
    desc: 'A wide ring of pyrotechnic bolts.' },
  { id: 'sep_xl', name: 'Blast Ring XL', cat: 'structure', tech: 'very_heavy', cost: 1050, mass: 0.5, size: 'XL',
    shape: 'decoupler', variant: 'ring', h: 0.26, r: 1.875, attach: STACK, decoupler: { force: 150 }, tolerance: 9, maxTemp: 1500,
    desc: 'The loudest way to leave a first stage behind.' },
  { id: 'dec_radial_s', name: 'Radial Release Pin', cat: 'structure', tech: 'general_construction', cost: 180, mass: 0.015,
    shape: 'radialdec', variant: 'pin', h: 0.4, rw: 0.14, t: 0.2, attach: RADIAL_DEC,
    decoupler: { force: 6 }, tolerance: 9, maxTemp: 1500,
    desc: 'A small side clamp for small side things.' },
  { id: 'dec_radial_l', name: 'Radial Release Truss', cat: 'structure', tech: 'heavy', cost: 640, mass: 0.2,
    shape: 'radialdec', variant: 'truss', h: 1.8, rw: 0.5, t: 0.6, attach: RADIAL_DEC,
    decoupler: { force: 70 }, tolerance: 9, maxTemp: 1500,
    desc: 'A braced stand-off for the heaviest side boosters.' },
  { id: 'adapter_xll', name: 'Taper Adapter XL-L', cat: 'structure', tech: 'very_heavy', cost: 620, mass: 0.5, size: 'XL',
    shape: 'adapter', h: 1.6, r: 1.875, rTop: 1.25, rBottom: 1.875, attach: STACK, tolerance: 8, maxTemp: 1500,
    drag: TAPER_DRAG,
    desc: 'Joins extra-large parts to large ones.' },
  { id: 'adapter_lm_flat', name: 'Step Plate L-M', cat: 'structure', tech: 'advanced_construction', cost: 240, mass: 0.12, size: 'L',
    shape: 'adapter', variant: 'flat', h: 0.3, r: 1.25, rTop: 0.625, rBottom: 1.25, attach: STACK, tolerance: 8, maxTemp: 1500,
    drag: { top: 0.7, bottom: 0.9, side: 0.5 },
    desc: 'A short ribbed plate for when there is no room for a taper.' },
  { id: 'adapter_ms_flat', name: 'Step Plate M-S', cat: 'structure', tech: 'advanced_construction', cost: 110, mass: 0.03, size: 'M',
    shape: 'adapter', variant: 'flat', h: 0.18, r: 0.625, rTop: 0.3125, rBottom: 0.625, attach: STACK, tolerance: 8, maxTemp: 1500,
    drag: { top: 0.7, bottom: 0.9, side: 0.5 },
    desc: 'A stubby medium-to-small plate.' },
  { id: 'coupler_bi', name: 'Twin Manifold', cat: 'structure', tech: 'advanced_construction', cost: 480, mass: 0.15, size: 'M',
    shape: 'multicoupler', h: 0.8, r: 0.625, rTop: 0.625, rBottom: 1.25, attach: STACK, multi: { count: 2, radius: 0.625 },
    tolerance: 9, maxTemp: 1500, drag: { top: 0.9, bottom: 0.9, side: 0.6 },
    desc: 'Splits one medium stack into a pair of engine mounts.' },
  { id: 'coupler_tri', name: 'Trefoil Manifold', cat: 'structure', tech: 'advanced_construction', cost: 720, mass: 0.22, size: 'M',
    shape: 'multicoupler', h: 0.9, r: 0.625, rTop: 0.625, rBottom: 1.25, attach: STACK, multi: { count: 3, radius: 0.66 },
    tolerance: 9, maxTemp: 1500, drag: { top: 0.9, bottom: 0.9, side: 0.6 },
    desc: 'Three engine mounts under one medium stack.' },
  { id: 'coupler_quad', name: 'Clover Manifold L', cat: 'structure', tech: 'very_heavy', cost: 1500, mass: 0.6, size: 'L',
    shape: 'multicoupler', h: 1.1, r: 1.25, rTop: 1.25, rBottom: 1.875, attach: STACK, multi: { count: 4, radius: 1.05 },
    tolerance: 9, maxTemp: 1500, drag: { top: 0.9, bottom: 0.9, side: 0.6 },
    desc: 'Four medium mounts beneath a large stack.' },
  { id: 'girder_s', name: 'Lattice Girder', cat: 'structure', tech: 'general_construction', cost: 60, mass: 0.03, size: 'S',
    shape: 'girder', h: 1.5, r: 0.3125, attach: STACK, tolerance: 30, maxTemp: 1800,
    desc: 'A stout lattice beam. Structural engineers call it "honest".' },
  { id: 'girder_long', name: 'Lattice Girder Long', cat: 'structure', tech: 'advanced_construction', cost: 110, mass: 0.06, size: 'S',
    shape: 'girder', h: 3.0, r: 0.3125, attach: STACK, tolerance: 30, maxTemp: 1800,
    desc: 'The same beam, twice as honest.' },
  { id: 'truss_m', name: 'Open Truss M', cat: 'structure', tech: 'advanced_construction', cost: 240, mass: 0.1, size: 'M',
    shape: 'girder', variant: 'truss', h: 1.875, r: 0.625, attach: STACK, tolerance: 22, maxTemp: 1800,
    drag: { top: 0.6, bottom: 0.6, side: 0.4 },
    desc: 'A round open truss section for stations and long ships.' },
  { id: 'beam_radial', name: 'Bracket Beam', cat: 'structure', tech: 'general_construction', cost: 45, mass: 0.02,
    shape: 'girder', variant: 'radial', h: 0.22, rw: 1.0, t: 0.22, attach: RADIAL, tolerance: 25, maxTemp: 1800,
    desc: 'A stubby outrigger beam that sticks straight out.' },
  { id: 'panel_hull', name: 'Hull Plate', cat: 'structure', tech: 'advanced_construction', cost: 40, mass: 0.02,
    shape: 'panel', h: 1.0, rw: 0.06, t: 1.0, attach: RADIAL, tolerance: 30, maxTemp: 2000,
    desc: 'A flat ribbed plate. Good for covering things you would rather not explain.' },
  { id: 'pylon_s', name: 'Stub Hardpoint', cat: 'structure', tech: 'aviation', cost: 120, mass: 0.02,
    shape: 'pylon', h: 0.7, rw: 0.3, t: 0.14, attach: RADIAL_DEC, tolerance: 14, maxTemp: 1800,
    desc: 'A short fixed pylon. Hang a jet, a pod or a tank on its rail: unlike a release clamp, it never lets go.' },
  { id: 'pylon_m', name: 'Reach Hardpoint', cat: 'structure', tech: 'aviation', cost: 190, mass: 0.04,
    shape: 'pylon', h: 1.1, rw: 0.6, t: 0.18, attach: RADIAL_DEC, tolerance: 14, maxTemp: 1800,
    desc: 'A longer pylon that holds an engine nacelle clear of the fuselage, or under a wing.' },
  { id: 'strut', name: 'Brace Strut', cat: 'structure', tech: 'general_construction', cost: 40, mass: 0.004,
    shape: 'strut', h: 0.16, rw: 0.9, t: 0.16, attach: RADIAL, tolerance: 12, maxTemp: 1800,
    desc: 'A bracing strut. Mount it facing a side booster up to 4 m away: it is made to length, and shares the load of the clamp.' },
  { id: 'fuel_line', name: 'Sip Fuel Line', cat: 'structure', tech: 'fuel_systems', cost: 80, mass: 0.004,
    shape: 'fuelline', h: 0.2, rw: 0.7, t: 0.14, attach: RADIAL, tolerance: 12, maxTemp: 1500,
    desc: 'A braided yellow hose with fittings, made to length to the tank it faces, up to 4 m away. Decorative, but very convincing.' },
  { id: 'clamp_pad', name: 'Pad Clamp Tower', cat: 'structure', tech: 'general_construction', cost: 150, mass: 0.02,
    shape: 'clamp', h: 2.4, rw: 1.3, t: 0.7, attach: RADIAL, decoupler: { force: 0 }, tolerance: 40, maxTemp: 2000,
    desc: 'A launch clamp tower. Holds the rocket steady and lets go when staged.' },
  { id: 'fairing_m', name: 'Shroud Nose M', cat: 'structure', tech: 'advanced_construction', cost: 320, mass: 0.09, size: 'M',
    shape: 'fairing', h: 2.2, r: 0.625, rTop: 0.02, rBottom: 0.625, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 2000,
    drag: { top: 0.09, bottom: 0.9, side: 0.4 },
    desc: 'A tall clamshell shroud for the top of the stack.' },
  { id: 'fairing_l', name: 'Shroud Nose L', cat: 'structure', tech: 'heavy', cost: 700, mass: 0.3, size: 'L',
    shape: 'fairing', h: 3.8, r: 1.25, rTop: 0.02, rBottom: 1.25, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 2000,
    drag: { top: 0.09, bottom: 0.9, side: 0.4 },
    desc: 'A big ogive shroud with a painted stripe.' },
  { id: 'fairing_xl', name: 'Shroud Nose XL', cat: 'structure', tech: 'very_heavy', cost: 1400, mass: 0.7, size: 'XL',
    shape: 'fairing', h: 5.4, r: 1.875, rTop: 0.02, rBottom: 1.875, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 2000,
    drag: { top: 0.09, bottom: 0.9, side: 0.4 },
    desc: 'The cathedral roof of launch vehicles.' },

  // ---------- Aero ----------
  { id: 'nose_s', name: 'Aero Nose S', cat: 'aero', tech: 'miniature', cost: 90, mass: 0.01, size: 'S',
    shape: 'nose', h: 0.6, r: 0.3125, rTop: 0.02, rBottom: 0.3125, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 1900,
    drag: NOSE_DRAG,
    desc: 'A small pointy end.' },
  { id: 'nose_xl', name: 'Aero Nose XL', cat: 'aero', tech: 'very_heavy', cost: 900, mass: 0.4, size: 'XL',
    shape: 'nose', h: 2.6, r: 1.875, rTop: 0.02, rBottom: 1.875, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 1900,
    drag: NOSE_DRAG,
    desc: 'The pointiest, biggest end of all.' },
  { id: 'nose_dome_m', name: 'Dome Cap M', cat: 'aero', tech: 'aerodynamics', cost: 120, mass: 0.03, size: 'M',
    shape: 'nose', variant: 'dome', h: 0.45, r: 0.625, rTop: 0.02, rBottom: 0.625, attach: TOP, topOnly: true, tolerance: 10, maxTemp: 2100,
    drag: { top: 0.25, bottom: 0.9, side: 0.4 },
    desc: 'A rounded cap for the tops of side boosters.' },
  { id: 'nose_slant', name: 'Slant Booster Cap', cat: 'aero', tech: 'aerodynamics', cost: 160, mass: 0.04, size: 'M',
    shape: 'nose', variant: 'slant', h: 1.3, r: 0.625, rTop: 0.02, rBottom: 0.625, attach: TOP, topOnly: true, tolerance: 8, maxTemp: 1900,
    drag: { top: 0.14, bottom: 0.9, side: 0.4 },
    desc: 'A lopsided cone that steers a spent booster away from the core.' },
  { id: 'fin_swept', name: 'Swept Fin', cat: 'aero', tech: 'aerodynamics', cost: 150, mass: 0.05,
    shape: 'fin', variant: 'swept', h: 1.5, rw: 1.1, t: 0.07, attach: RADIAL, fin: { area: 1.5, control: false }, tolerance: 6, maxTemp: 1600,
    desc: 'A raked-back fin for rockets that want to look fast.' },
  { id: 'fin_broad', name: 'Broad Fin L', cat: 'aero', tech: 'heavy', cost: 340, mass: 0.14,
    shape: 'fin', variant: 'broad', h: 2.4, rw: 1.8, t: 0.1, attach: RADIAL, fin: { area: 3.6, control: false }, tolerance: 6, maxTemp: 1600,
    desc: 'A big stabiliser for big first stages.' },
  { id: 'fin_ctrl_l', name: 'Steering Vane L', cat: 'aero', tech: 'heavy', cost: 620, mass: 0.16,
    shape: 'fin', variant: 'broad', h: 2.0, rw: 1.5, t: 0.1, attach: RADIAL, fin: { area: 2.6, control: true }, tolerance: 6, maxTemp: 1600,
    desc: 'A large fin with a powered trailing edge.' },
  { id: 'fin_grid', name: 'Lattice Vane', cat: 'aero', tech: 'aerodynamics', cost: 420, mass: 0.06,
    shape: 'fin', variant: 'grid', h: 0.9, rw: 0.8, t: 0.12, attach: RADIAL, fin: { area: 0.8, control: true }, tolerance: 10, maxTemp: 2200,
    desc: 'A steerable grid of little blades. Shrugs off re-entry heat.' },
  { id: 'airbrake', name: 'Flap Air Brake', cat: 'aero', tech: 'aerodynamics', cost: 380, mass: 0.04,
    shape: 'airbrake', h: 0.9, rw: 0.1, t: 0.6, attach: RADIAL, airbrake: { area: 1.4 }, tolerance: 10, maxTemp: 2000,
    desc: 'A hinged plate that swings out into the airflow. Toggle with the brakes.' },
  { id: 'intake_cone', name: 'Gulp Shock Cone', cat: 'aero', tech: 'supersonic_flight', cost: 520, mass: 0.1, size: 'M',
    shape: 'intake', variant: 'cone', h: 1.1, r: 0.625, rTop: 0.02, rBottom: 0.625, attach: TOP, topOnly: true, tolerance: 12, maxTemp: 2100,
    drag: { top: 0.14, bottom: 0.9, side: 0.4 },
    desc: 'A spiked supersonic air intake for the nose of an engine nacelle.' },
  { id: 'intake_ring', name: 'Gulp Ring Intake', cat: 'aero', tech: 'aviation', cost: 280, mass: 0.08, size: 'M',
    shape: 'intake', variant: 'ring', h: 0.5, r: 0.625, rTop: 0.5, rBottom: 0.625, attach: TOP, topOnly: true, tolerance: 12, maxTemp: 1900,
    drag: { top: 0.3, bottom: 0.9, side: 0.4 },
    desc: 'An open-mouthed intake with a fan behind it.' },
  { id: 'intake_s', name: 'Gulp Ring Intake S', cat: 'aero', tech: 'aviation', cost: 150, mass: 0.02, size: 'S',
    shape: 'intake', variant: 'ring', h: 0.3, r: 0.3125, rTop: 0.25, rBottom: 0.3125, attach: TOP, topOnly: true, tolerance: 12, maxTemp: 1900,
    drag: { top: 0.3, bottom: 0.9, side: 0.4 },
    desc: 'A small round intake for small round jets.' },
  { id: 'intake_gill', name: 'Gill Side Intake', cat: 'aero', tech: 'aviation', cost: 190, mass: 0.02,
    shape: 'intake', variant: 'scoop', h: 0.8, rw: 0.22, t: 0.4, attach: RADIAL, tolerance: 12, maxTemp: 1900,
    desc: 'A scoop that bolts to the side of the fuselage.' },
  { id: 'heatshield_s', name: 'Ablative Shield S', cat: 'aero', tech: 'miniature', cost: 160, mass: 0.025, size: 'S',
    shape: 'heatshield', h: 0.12, r: 0.33, attach: STACK, res: { ablator: 50 }, heatshield: true, tolerance: 9, maxTemp: 3400,
    drag: SHIELD_DRAG,
    desc: 'A saucer-sized shield for probes and Thimble pods.' },
  { id: 'heatshield_xl', name: 'Ablative Shield XL', cat: 'aero', tech: 'very_heavy', cost: 1300, mass: 0.9, size: 'XL',
    shape: 'heatshield', h: 0.4, r: 1.95, attach: STACK, res: { ablator: 1800 }, heatshield: true, tolerance: 9, maxTemp: 3400,
    drag: SHIELD_DRAG,
    desc: 'Enough ablator to bring a small building back from orbit.' },

  // ---------- Wings ----------
  { id: 'wing_stub', name: 'Stub Wing', cat: 'wings', tech: 'aviation', cost: 160, mass: 0.05,
    shape: 'wing', variant: 'rect', h: 1.0, rw: 1.2, t: 0.1, attach: WING, wing: { area: 1.2, control: false, sweep: 0 }, tolerance: 12, maxTemp: 1700,
    desc: 'A short square wing section. Stack them outward for more span.' },
  { id: 'wing_broad', name: 'Broadwing Panel', cat: 'wings', tech: 'aviation', cost: 420, mass: 0.2,
    shape: 'wing', variant: 'rect', h: 2.0, rw: 2.6, t: 0.16, attach: WING, wing: { area: 5.0, control: false, sweep: 4 }, tolerance: 12, maxTemp: 1700,
    desc: 'A straight, honest main wing with visible spars.' },
  { id: 'wing_glide', name: 'Glide Swept Wing', cat: 'wings', tech: 'aviation', cost: 520, mass: 0.18,
    shape: 'wing', variant: 'swept', h: 2.2, rw: 3.0, t: 0.14, attach: WING, wing: { area: 4.4, control: false, sweep: 28 }, tolerance: 12, maxTemp: 1700,
    desc: 'A tapered swept wing for fast, graceful aeroplanes.' },
  { id: 'wing_arrow', name: 'Arrow Delta Wing', cat: 'wings', tech: 'supersonic_flight', cost: 780, mass: 0.26,
    shape: 'wing', variant: 'delta', h: 3.6, rw: 2.6, t: 0.14, attach: WING, wing: { area: 5.2, control: false, sweep: 52 }, tolerance: 14, maxTemp: 2200,
    desc: 'A heat-tolerant delta for spaceplanes.' },
  { id: 'wing_longspan', name: 'Longspan Wing', cat: 'wings', tech: 'supersonic_flight', cost: 1500, mass: 0.5,
    shape: 'wing', variant: 'swept', h: 3.4, rw: 5.2, t: 0.22, attach: WING, wing: { area: 12.5, control: false, sweep: 22 }, tolerance: 12, maxTemp: 1900,
    desc: 'An enormous wing for enormous aeroplanes.' },
  { id: 'wing_strake', name: 'Strake', cat: 'wings', tech: 'aerodynamics', cost: 120, mass: 0.03,
    shape: 'wing', variant: 'strake', h: 2.2, rw: 0.5, t: 0.08, attach: WING, wing: { area: 0.6, control: false, sweep: 70 }, tolerance: 12, maxTemp: 2000,
    desc: 'A long sliver of wing that tidies up the airflow.' },
  { id: 'wing_tip', name: 'Tip Winglet', cat: 'wings', tech: 'aerodynamics', cost: 110, mass: 0.02,
    shape: 'wing', variant: 'winglet', h: 0.9, rw: 0.8, t: 0.06, attach: WING, wing: { area: 0.5, control: false, sweep: 35 }, tolerance: 12, maxTemp: 1700,
    desc: 'A small swept tip. Adds a little lift and a lot of style.' },
  { id: 'canard', name: 'Whisker Canard', cat: 'wings', tech: 'aerodynamics', cost: 340, mass: 0.04,
    shape: 'wing', variant: 'canard', h: 0.8, rw: 1.0, t: 0.07, attach: WING, wing: { area: 0.6, control: 'pitch', sweep: 30 }, tolerance: 12, maxTemp: 1800,
    desc: 'An all-moving foreplane. Mount near the nose for crisp pitch control.' },
  { id: 'canard_big', name: 'Feather Canard L', cat: 'wings', tech: 'supersonic_flight', cost: 620, mass: 0.1,
    shape: 'wing', variant: 'canard', h: 1.4, rw: 1.8, t: 0.1, attach: WING, wing: { area: 1.8, control: 'pitch', sweep: 38 }, tolerance: 12, maxTemp: 2100,
    desc: 'A big all-moving foreplane for heavy spaceplanes.' },
  { id: 'elevon_s', name: 'Flick Elevon S', cat: 'wings', tech: 'aviation', cost: 180, mass: 0.02,
    shape: 'elevon', h: 0.4, rw: 1.0, t: 0.06, attach: RADIAL, wing: { area: 0.4, control: 'auto' }, tolerance: 12, maxTemp: 1700,
    desc: 'A small hinged control surface. Works out for itself whether it is pitch or roll.' },
  { id: 'elevon_m', name: 'Flick Elevon M', cat: 'wings', tech: 'aviation', cost: 300, mass: 0.04,
    shape: 'elevon', h: 0.55, rw: 2.0, t: 0.07, attach: RADIAL, wing: { area: 1.0, control: 'auto' }, tolerance: 12, maxTemp: 1700,
    desc: 'A wing-width control surface.' },
  { id: 'elevon_l', name: 'Flick Elevon L', cat: 'wings', tech: 'supersonic_flight', cost: 520, mass: 0.08,
    shape: 'elevon', h: 0.8, rw: 3.0, t: 0.09, attach: RADIAL, wing: { area: 2.2, control: 'auto' }, tolerance: 14, maxTemp: 2200,
    desc: 'A long heat-tolerant control surface for delta wings.' },
  { id: 'tail_rudder', name: 'Rudder Tail Fin', cat: 'wings', tech: 'aviation', cost: 360, mass: 0.08,
    shape: 'tailfin', h: 1.8, rw: 1.7, t: 0.1, attach: WING, wing: { area: 1.9, control: 'yaw', sweep: 35 }, tolerance: 12, maxTemp: 1700,
    desc: 'A proper aeroplane tail with a hinged rudder.' },
  { id: 'tail_swallow', name: 'Swallowtail Fin', cat: 'wings', tech: 'aviation', cost: 240, mass: 0.04,
    shape: 'tailfin', variant: 'small', h: 1.1, rw: 1.1, t: 0.07, attach: WING, wing: { area: 0.8, control: 'auto', sweep: 40 }, tolerance: 12, maxTemp: 1700,
    desc: 'A small all-purpose tail surface: mount flat for a tailplane, upright for a fin.' },

  // ---------- Ground ----------
  { id: 'leg_sprig', name: 'Sprig Landing Leg', cat: 'ground', tech: 'landing', cost: 190, mass: 0.02,
    shape: 'leg', variant: 'small', h: 0.7, rw: 0.2, t: 0.14, attach: RADIAL, legs: { reach: 0.6, spread: 0.5, stroke: 0.18 }, tolerance: 12, maxTemp: 1500,
    desc: 'A spindly leg for probes and small landers. Toggle with G.' },
  { id: 'leg_stilt', name: 'Stilt Heavy Leg', cat: 'ground', tech: 'heavy', cost: 780, mass: 0.2,
    shape: 'leg', variant: 'heavy', h: 2.2, rw: 0.5, t: 0.36, attach: RADIAL, legs: { reach: 2.1, spread: 1.7, stroke: 0.55 }, tolerance: 18, maxTemp: 1600,
    desc: 'A braced leg with a wide footpad for heavy landers. Toggle with G.' },
  { id: 'leg_heron', name: 'Heron Folding Leg', cat: 'ground', tech: 'landing', cost: 640, mass: 0.09,
    shape: 'leg', variant: 'fold', h: 3.8, rw: 0.26, t: 0.62, aRad: 0.2, attach: RADIAL, legs: { reach: 3.8, spread: 2.9, stroke: 0.4, foot: 0.24 }, tolerance: 22, maxTemp: 1900,
    desc: 'A long leg for a booster that comes back. It lies flat against the tank for the whole flight and swings down and out just before touchdown. Toggle with G.' },
  { id: 'wheel_scamper', name: 'Scamper Rover Wheel', cat: 'ground', tech: 'ground_ops', cost: 320, mass: 0.04,
    shape: 'wheel', h: 0.7, rw: 0.5, t: 0.6, attach: RADIAL,
    wheel: { radius: 0.3, drive: 1.2, brake: 3, steer: true, maxSpeed: 18, elecUse: 0.6 }, tolerance: 22, maxTemp: 1300,
    desc: 'A sprung wire-mesh wheel with its own motor.' },
  { id: 'wheel_lumber', name: 'Lumber Rover Wheel', cat: 'ground', tech: 'ground_ops', cost: 760, mass: 0.16,
    shape: 'wheel', variant: 'big', h: 1.4, rw: 0.9, t: 1.2, attach: RADIAL,
    wheel: { radius: 0.6, drive: 4.5, brake: 10, steer: true, maxSpeed: 28, elecUse: 1.8 }, tolerance: 35, maxTemp: 1300,
    desc: 'A chunky knobbled tyre on long-travel suspension.' },
  { id: 'gear_tuck_s', name: 'Tuck Nose Gear', cat: 'ground', tech: 'aviation', cost: 300, mass: 0.05,
    shape: 'wheel', variant: 'gear', h: 0.9, rw: 0.8, t: 0.3, attach: RADIAL,
    wheel: { radius: 0.18, drive: 0, brake: 5, steer: true, maxSpeed: 110, elecUse: 0, retract: true }, tolerance: 40, maxTemp: 1700,
    desc: 'Retractable, steerable nose gear. Toggle with G.' },
  { id: 'gear_tuck_m', name: 'Tuck Main Gear', cat: 'ground', tech: 'aviation', cost: 450, mass: 0.1,
    shape: 'wheel', variant: 'gear', h: 1.2, rw: 1.1, t: 0.44, attach: RADIAL,
    wheel: { radius: 0.27, drive: 0, brake: 14, steer: false, maxSpeed: 120, elecUse: 0, retract: true }, tolerance: 50, maxTemp: 1700,
    desc: 'Retractable twin-wheel main gear with brakes. Toggle with G.' },
  { id: 'gear_peg', name: 'Peg Fixed Gear', cat: 'ground', tech: 'aviation', cost: 140, mass: 0.04,
    shape: 'wheel', variant: 'fixed', h: 0.5, rw: 0.7, t: 0.26, attach: RADIAL,
    wheel: { radius: 0.2, drive: 0, brake: 4, steer: false, maxSpeed: 70, elecUse: 0 }, tolerance: 40, maxTemp: 1500,
    desc: 'A fixed wheel on a sprung strut with a streamlined spat.' },

  // ---------- Utility ----------
  { id: 'battery_s', name: 'Cell Pack S', cat: 'utility', tech: 'miniature', cost: 90, mass: 0.006, size: 'S',
    shape: 'battery', h: 0.12, r: 0.3125, attach: STACK, res: { elec: 100 }, tolerance: 8, maxTemp: 1400,
    desc: 'A small disc of stored charge.' },
  { id: 'battery_l', name: 'Cell Pack L', cat: 'utility', tech: 'advanced_electrics', cost: 620, mass: 0.08, size: 'L',
    shape: 'battery', h: 0.3, r: 1.25, attach: STACK, res: { elec: 1600 }, tolerance: 8, maxTemp: 1400,
    desc: 'A large battery ring for stations and ion ships.' },
  { id: 'battery_brick', name: 'Cell Brick', cat: 'utility', tech: 'electrics', cost: 70, mass: 0.004,
    shape: 'battery_radial', h: 0.3, rw: 0.12, t: 0.24, attach: RADIAL, res: { elec: 60 }, tolerance: 8, maxTemp: 1400,
    desc: 'A stick-on battery with a charge light.' },
  { id: 'solar_tile', name: 'Sunfoil Tile', cat: 'utility', tech: 'electrics', cost: 120, mass: 0.004,
    shape: 'solar', variant: 'fixed', h: 0.45, rw: 0.04, t: 0.45, attach: RADIAL, solar: { rate: 0.3, span: 0, fixed: true }, tolerance: 8, maxTemp: 1500,
    desc: 'A flat fixed solar tile. Nothing to unfold, nothing to snap off.' },
  { id: 'solar_slab', name: 'Sunfoil Slab', cat: 'utility', tech: 'advanced_electrics', cost: 300, mass: 0.012,
    shape: 'solar', variant: 'fixed', h: 1.2, rw: 0.05, t: 0.7, attach: RADIAL, solar: { rate: 0.9, span: 0, fixed: true }, tolerance: 8, maxTemp: 1500,
    desc: 'A long fixed panel for rover decks and probe flanks.' },
  { id: 'solar_wing', name: 'Sunfoil Wing', cat: 'utility', tech: 'advanced_electrics', cost: 1100, mass: 0.07,
    shape: 'solar', variant: 'wing', h: 1.2, rw: 0.18, t: 0.9, attach: RADIAL, solar: { rate: 6, span: 5.6 }, tolerance: 5, maxTemp: 1300,
    desc: 'A long folding array on a hinged boom. Toggle with U.' },
  { id: 'solar_grand', name: 'Sunfoil Grand Array', cat: 'utility', tech: 'high_power', cost: 3400, mass: 0.28,
    shape: 'solar', variant: 'grand', h: 2.0, rw: 0.3, t: 1.6, attach: RADIAL, solar: { rate: 22, span: 10.5 }, tolerance: 5, maxTemp: 1300,
    desc: 'A station-class double array. Feeds ion drives comfortably. Toggle with U.' },
  { id: 'solar_fan', name: 'Sunfoil Fan', cat: 'utility', tech: 'high_power', cost: 1900, mass: 0.08,
    shape: 'solar', variant: 'fan', h: 0.9, rw: 0.24, t: 0.5, attach: RADIAL, solar: { rate: 8, span: 2.8 }, tolerance: 5, maxTemp: 1300,
    desc: 'A pleated circular array that opens like a paper fan. Toggle with U.' },
  { id: 'gen_glowworm', name: 'Glowworm Isotope Cell', cat: 'utility', tech: 'high_power', cost: 14000, mass: 0.08,
    shape: 'rtg', h: 0.7, rw: 0.36, t: 0.36, attach: RADIAL, generator: { rate: 0.75 }, tolerance: 7, maxTemp: 1500,
    desc: 'Warm to the touch and makes charge for decades, sun or no sun.' },
  { id: 'gen_fizz', name: 'Fizz Fuel Cell', cat: 'utility', tech: 'advanced_electrics', cost: 750, mass: 0.05,
    shape: 'fuelcell', h: 0.4, rw: 0.22, t: 0.34, attach: RADIAL, generator: { rate: 1.5, fuelUse: 0.0025 }, tolerance: 7, maxTemp: 1500,
    desc: 'Turns a trickle of propellant into charge. And a little water.' },
  { id: 'gyro_s', name: 'Gyro Ring S', cat: 'utility', tech: 'miniature', cost: 360, mass: 0.03, size: 'S',
    shape: 'gyro', h: 0.15, r: 0.3125, attach: STACK, torque: 4, tolerance: 9, maxTemp: 1500,
    desc: 'Small reaction wheels for small craft.' },
  { id: 'gyro_l', name: 'Gyro Ring L', cat: 'utility', tech: 'orbital_assembly', cost: 1500, mass: 0.3, size: 'L',
    shape: 'gyro', h: 0.4, r: 1.25, attach: STACK, torque: 45, tolerance: 9, maxTemp: 1500,
    desc: 'Heavy flywheels that can swing a station around.' },
  { id: 'rcs_linear', name: 'Huff Linear Port', cat: 'utility', tech: 'orbital_assembly', cost: 160, mass: 0.015,
    shape: 'rcs', variant: 'linear', h: 0.2, rw: 0.18, t: 0.16, attach: RADIAL, rcs: { thrust: 2.0, isp: 240, linear: true }, tolerance: 8, maxTemp: 1500,
    desc: 'A single thruster that pushes straight outward.' },
  { id: 'rcs_gust', name: 'Gust Thruster Block', cat: 'utility', tech: 'orbital_assembly', cost: 620, mass: 0.1,
    shape: 'rcs', variant: 'big', h: 0.45, rw: 0.36, t: 0.45, attach: RADIAL, rcs: { thrust: 4.0, isp: 260 }, tolerance: 8, maxTemp: 1500,
    desc: 'A five-nozzle block for heavy tugs and stations.' },
  { id: 'dock_l', name: 'Latch Ring L', cat: 'utility', tech: 'orbital_assembly', cost: 980, mass: 0.3, size: 'L',
    shape: 'dock', h: 0.4, r: 1.25, attach: STACK, dock: { size: 'L' }, tolerance: 9, maxTemp: 1700,
    drag: DOCK_DRAG,
    desc: 'A wide docking port for station modules.' },
  { id: 'light_glim', name: 'Glim Spotlight', cat: 'utility', tech: 'electrics', cost: 100, mass: 0.004,
    shape: 'light', h: 0.2, rw: 0.22, t: 0.2, attach: RADIAL, light: { range: 60 }, tolerance: 8, maxTemp: 1500,
    desc: 'A small lamp for seeing where the ground is.' },
  { id: 'light_glare', name: 'Glare Floodlight', cat: 'utility', tech: 'advanced_electrics', cost: 260, mass: 0.012,
    shape: 'light', variant: 'flood', h: 0.3, rw: 0.26, t: 0.5, attach: RADIAL, light: { range: 180 }, tolerance: 8, maxTemp: 1500,
    desc: 'A wide twin floodlight for landing sites and rover noses.' },
  { id: 'ladder_rung', name: 'Rung Ladder', cat: 'utility', tech: 'landing', cost: 60, mass: 0.005,
    shape: 'ladder', h: 1.2, rw: 0.12, t: 0.4, attach: RADIAL, tolerance: 12, maxTemp: 1600,
    desc: 'Fixed rungs. Pips insist on them.' },
  { id: 'ladder_reach', name: 'Reach Folding Ladder', cat: 'utility', tech: 'ground_ops', cost: 240, mass: 0.012,
    shape: 'ladder', variant: 'telescopic', h: 0.6, rw: 0.16, t: 0.44, attach: RADIAL, tolerance: 12, maxTemp: 1600,
    desc: 'A telescoping ladder that slides down to the ground.' },
  { id: 'chute_grand', name: 'Grand Canopy M', cat: 'utility', tech: 'landing', cost: 900, mass: 0.3, size: 'M',
    shape: 'chute', h: 0.4, r: 0.625, attach: TOP, topOnly: true,
    chute: { area: 1300, semiArea: 36, fullAlt: 900, maxMach: 0.4, strength: 450, count: 3, drogue: { area: 30, maxMach: 3, strength: 450, minPressure: 0.0002 } }, tolerance: 9, maxTemp: 1500,
    drag: { top: 0.4, bottom: 0.9, side: 0.4 },
    desc: 'A triple-canopy pack for the top of medium stacks.' },
  { id: 'chute_drogue', name: 'Streamer Drogue', cat: 'utility', tech: 'landing', cost: 300, mass: 0.06, size: 'S',
    shape: 'chute', variant: 'drogue', h: 0.3, r: 0.32, attach: TOP, topOnly: true,
    chute: { area: 70, semiArea: 18, fullAlt: 2500, maxMach: 3, strength: 400, minPressure: 0.0002 }, tolerance: 9, maxTemp: 1900,
    drag: { top: 0.4, bottom: 0.9, side: 0.4 },
    desc: 'A small tough chute that opens early and fast to take the edge off.' },
  { id: 'chute_drogue_radial', name: 'Side Drogue', cat: 'utility', tech: 'landing', cost: 340, mass: 0.06,
    shape: 'chute_radial', variant: 'drogue', h: 0.5, rw: 0.22, t: 0.3, attach: RADIAL,
    chute: { area: 60, semiArea: 15, fullAlt: 2500, maxMach: 3, strength: 350, minPressure: 0.0002 }, tolerance: 9, maxTemp: 1900,
    desc: 'A side-mounted drogue for stabilising hot, fast descents.' },
  { id: 'antenna_saucer', name: 'Saucer Relay Dish', cat: 'utility', tech: 'deep_comms', cost: 900, mass: 0.05,
    shape: 'antenna', variant: 'dish', h: 0.8, rw: 0.5, t: 0.8, attach: RADIAL, antenna: { rate: 3, range: 6e10 }, tolerance: 6, maxTemp: 1400,
    desc: 'A fixed dish that reaches the inner worlds.' },
  { id: 'antenna_longear', name: 'Longear Deep-Space Dish', cat: 'utility', tech: 'deep_comms', cost: 2800, mass: 0.2,
    shape: 'antenna', variant: 'bigdish', h: 1.0, rw: 0.5, t: 1.0, attach: RADIAL, antenna: { rate: 8, range: 8e11 }, tolerance: 5, maxTemp: 1400,
    desc: 'A folding mesh dish that opens to three metres and hears whispers from the gas giant.' },

  // ---------- Science ----------
  { id: 'sci_grav', name: 'Plumb Gravimeter', cat: 'science', tech: 'field_science', cost: 800, mass: 0.01,
    shape: 'sci_small', variant: 'grav', h: 0.3, rw: 0.2, t: 0.2, attach: RADIAL, experiment: 'gravity', tolerance: 6, maxTemp: 1300,
    desc: 'A very small weight on a very fine spring.' },
  { id: 'sci_seis', name: 'Thump Seismometer', cat: 'science', tech: 'field_science', cost: 700, mass: 0.01,
    shape: 'sci_small', variant: 'seis', h: 0.26, rw: 0.22, t: 0.26, attach: RADIAL, experiment: 'seismic', tolerance: 20, maxTemp: 1300,
    desc: 'Listens to the ground. Works best after a firm landing.' },
  { id: 'sci_sniffer', name: 'Sniffer Atmosphere Analyser', cat: 'science', tech: 'field_science', cost: 950, mass: 0.02,
    shape: 'sci_small', variant: 'sniffer', h: 0.4, rw: 0.28, t: 0.3, attach: RADIAL, experiment: 'atmosphere', tolerance: 6, maxTemp: 1500,
    desc: 'Takes a sip of whatever passes for air and writes down the recipe.' },
  { id: 'sci_compass', name: 'Compass Boom', cat: 'science', tech: 'advanced_science', cost: 1100, mass: 0.02,
    shape: 'sci_small', variant: 'boom', h: 0.24, rw: 1.4, t: 0.2, attach: RADIAL, experiment: 'magnetic', tolerance: 5, maxTemp: 1300,
    desc: 'A magnetometer on a long boom, well away from the noisy electrics.' },
  { id: 'sci_scope', name: 'Peeper Survey Scope', cat: 'science', tech: 'advanced_science', cost: 2400, mass: 0.12,
    shape: 'sci_jar', variant: 'scope', h: 0.9, rw: 0.44, t: 0.44, attach: RADIAL, experiment: 'survey', tolerance: 5, maxTemp: 1300,
    desc: 'A gold-wrapped telescope for mapping worlds from orbit.' },
  { id: 'sci_lab', name: 'Tinker Lab Module', cat: 'science', tech: 'advanced_science', cost: 6800, mass: 3.2, size: 'L',
    shape: 'lab', h: 3.0, r: 1.25, attach: STACK, crew: 2, res: { elec: 200 }, experiment: 'lab_study', lab: { rate: 1, mult: 1.5, elecUse: 0.4 }, tolerance: 8, maxTemp: 1500,
    desc: 'A pressurised workshop for two. Benches, sample racks and a slightly sticky centrifuge.' },

  // ---------- The Shearwater stack (docs/SHEARWATER.md): a two-stage methane and oxygen rocket, 5.6 m across ----------
  { id: 'eng_peregrine33', name: 'Peregrine Cluster 33', cat: 'engines', tech: 'very_heavy', cost: 98000, mass: 17.0, size: 'XXL',
    joint: 2.6, shape: 'engine', variant: 'cluster33', h: 3.2, r: 2.8125, attach: STACK,
    engine: { type: 'liquid', prop: 'methalox', thrust: 0, ispVac: 0, ispAtm: 0, gimbal: 0,   // filled from the rings below
      rings: [{ n: 3, thrust: 340, ispVac: 350, ispAtm: 330, gimbal: 8, radius: 0.36 }, { n: 10, thrust: 340, ispVac: 350, ispAtm: 330, gimbal: 8, radius: 1.22 },
        { n: 20, thrust: 340, ispVac: 350, ispAtm: 330, gimbal: 0, radius: 2.38 }],
      modes: [{ name: 'All 33', rings: [0, 1, 2] }, { name: 'Inner 13', rings: [0, 1] }, { name: 'Centre 3', rings: [0] }] },
    tolerance: 8, maxTemp: 1900,
    desc: 'Thirty-three Peregrine engines on one thrust plate: three in the centre, ten round them, twenty on the rim. The inner thirteen steer. It can burn all thirty-three, the inner thirteen, or the centre three.' },
  { id: 'eng_peregrine6', name: 'Peregrine Mount 3+3', cat: 'engines', tech: 'very_heavy', cost: 26000, mass: 16.0, size: 'XXL',
    joint: 2, shape: 'engine', variant: 'cluster6', h: 3.6, r: 2.8125, attach: STACK,
    engine: { type: 'liquid', prop: 'methalox', thrust: 0, ispVac: 0, ispAtm: 0, gimbal: 0,
      rings: [{ n: 3, thrust: 340, ispVac: 350, ispAtm: 330, gimbal: 8, radius: 0.5 }, { n: 3, thrust: 375, ispVac: 380, ispAtm: 200, gimbal: 0, radius: 1.75, vacuum: true }],
      modes: [{ name: 'All 6', rings: [0, 1] }, { name: 'Sea-level 3', rings: [0] }, { name: 'Vacuum 3', rings: [1] }] },
    tolerance: 8, maxTemp: 1900,
    desc: 'Three steering sea-level Peregrines in the centre and three wide-belled vacuum Peregrines around them. Burn all six, or either three.' },
  { id: 'tank_xxl_long', name: 'Stalwart Tank XXL-200', cat: 'tanks', tech: 'very_heavy', cost: 21000, mass: 25.0, size: 'XXL',
    joint: 2.6, shape: 'tank', variant: 'steel', h: 18.75, r: 2.8125, attach: STACK, res: { lox: 156520, ch4: 43480 }, tolerance: 7, maxTemp: 1500,
    desc: 'A stainless tank for two liquids: 157 tonnes of liquid oxygen above 43 tonnes of liquid methane, in the 3.6 to 1 the Peregrine burns.' },
  { id: 'tank_xxl_ship', name: 'Shearwater Tank XXL-160', cat: 'tanks', tech: 'very_heavy', cost: 19000, mass: 16.2, size: 'XXL',
    joint: 2, tiles: true, shape: 'tank', variant: 'steel', h: 15, r: 2.8125, attach: STACK, res: { lox: 125220, ch4: 34780 }, tolerance: 7, maxTemp: 1700,
    desc: 'The ship\'s own tank, tiled down one side: 125 tonnes of liquid oxygen and 35 tonnes of liquid methane.' },
  { id: 'ring_hotstage', name: 'Hot-Stage Ring XXL', cat: 'structure', tech: 'very_heavy', cost: 4200, mass: 3.0, size: 'XXL',
    joint: 2, shape: 'hotring', h: 2.2, r: 2.8125, attach: STACK, decoupler: { force: 40, hot: true }, command: 'probe', crew: 0, torque: 60, res: { elec: 600 }, elecDrain: 0.2,
    tolerance: 9, maxTemp: 2000,
    desc: 'A vented ring on top of a booster. The stage above lights its engines through the vents before it lets go, and the ring stays on the booster. It also carries the booster\'s guidance.' },
  { id: 'pod_shearwater', name: 'Shearwater Forward Section', cat: 'command', tech: 'very_heavy', cost: 42000, mass: 18.3, size: 'XXL',
    joint: 2, tiles: true, shape: 'capsule', variant: 'ogive', h: 9.0, r: 2.8125, rTop: 0.35, rBottom: 2.8125, attach: STACK,
    command: 'crew', crew: 6, torque: 120, res: { mono: 600, elec: 2400 }, tolerance: 12, maxTemp: 2300,
    drag: { top: 0.15, bottom: 0.9, side: 0.45 }, experiment: 'crew_report', comY: -1.5,
    desc: 'The front of the ship: a long steel nose with the crew deck inside.' },
  { id: 'bay_shearwater', name: 'Shearwater Cargo Bay', cat: 'structure', tech: 'very_heavy', cost: 9000, mass: 77.0, freight: 68, size: 'XXL',
    joint: 2, tiles: true, shape: 'cargobay', h: 4.5, r: 2.8125, attach: STACK, tolerance: 10, maxTemp: 2300,
    desc: 'A loaded cargo bay: sixty-eight tonnes of freight bound for Pell behind a steel door. The ship is sized to carry it, and cannot reach Pell with it unless it is refuelled in orbit.' },
  { id: 'bay_shearwater_empty', name: 'Shearwater Cargo Bay (unloaded)', cat: 'structure', tech: 'very_heavy', cost: 9000, mass: 9.0, size: 'XXL',
    joint: 2, tiles: true, shape: 'cargobay', h: 4.5, r: 2.8125, attach: STACK, tolerance: 10, maxTemp: 2300,
    desc: 'The same cargo bay with its freight delivered: nine tonnes of steel door and frames. This is how the ship comes home, and the only way its six engines can set it down.' },
  { id: 'fin_grid_xxl', name: 'Lattice Vane XXL', cat: 'aero', tech: 'very_heavy', cost: 2600, mass: 1.1,
    joint: 2, shape: 'fin', variant: 'grid', h: 2.4, rw: 2.6, t: 0.3, attach: RADIAL, fin: { area: 6.2, control: true }, tolerance: 10, maxTemp: 2300,
    desc: 'A grid fin the size of a garage door, for steering a very large booster on its way down.' },
  { id: 'pin_catch', name: 'Catch Pin', cat: 'structure', tech: 'very_heavy', cost: 900, mass: 0.35,
    shape: 'catchpin', h: 0.5, rw: 0.55, t: 0.5, attach: RADIAL, catchPin: true, aRad: 0.1, tolerance: 30, maxTemp: 2300,
    desc: 'A stub of solid steel that sticks out of a stage near its top. A stage with two of these and no legs is built to be caught by its pins, and flies back to the Catch Tower to be taken by its arms.' },
  { id: 'core_deepwell', name: 'Deepwell Avionics Nose', cat: 'command', tech: 'very_heavy', cost: 16000, mass: 9.0, size: 'XXL',
    joint: 2, shape: 'capsule', variant: 'ogive', h: 6.0, r: 2.8125, rTop: 0.35, rBottom: 2.8125, attach: STACK,
    command: 'probe', crew: 0, torque: 160, res: { mono: 2400, elec: 4000 }, elecDrain: 0.2, generator: { rate: 0.6 }, tolerance: 10, maxTemp: 2000,
    drag: { top: 0.15, bottom: 0.9, side: 0.45 }, comY: -1.0,
    desc: 'The front of a propellant depot: a steel nose with no crew deck, only the computers, thruster propellant and a small generator that keep a depot pointing where it should for years.' },
  { id: 'rcs_xxl', name: 'Squall Thruster Pod', cat: 'utility', tech: 'very_heavy', cost: 900, mass: 0.25,
    shape: 'rcs', h: 0.9, rw: 0.5, t: 0.9, attach: RADIAL, rcs: { thrust: 15, isp: 240 }, res: { mono: 600 }, tolerance: 10, maxTemp: 2000,
    desc: 'A cluster of thrusters for a very large ship: fifteen times the push of a Huff block. It carries 600 kg of its own monopropellant, turns and shifts a hundred-tonne ship for docking, and gives the gentle push that settles propellant in the tanks. Toggle with R.' },
  { id: 'port_side', name: 'Flank Port', cat: 'utility', tech: 'very_heavy', cost: 1400, mass: 0.6,
    shape: 'sideport', h: 1.6, rw: 0.7, t: 1.6, attach: RADIAL, dock: { size: 'Flank', side: true }, pipe: 300, aRad: 0.5, tolerance: 12, maxTemp: 2000,
    desc: 'A docking port that looks out of the side of a hull, with a propellant line through it. Two ships that carry one each dock side by side, and liquid oxygen and methane are pumped across at 300 kg a second while the tanks are settled. It mates only with another Flank Port.' },
  { id: 'flap_fore', name: 'Shearwater Forward Flap', cat: 'aero', tech: 'very_heavy', cost: 1800, mass: 1.0,
    joint: 2, tiles: true, shape: 'flap', variant: 'fore', h: 4.6, rw: 2.3, t: 0.3, attach: RADIAL, flap: { area: 8, where: 'fore' }, aRad: 0.7, tolerance: 10, maxTemp: 2300,
    desc: 'One of the ship\'s two forward flaps: a steel plate hinged along the hull that folds up out of the wind. With the aft pair it balances the ship as it falls belly first, and steers it.' },
  { id: 'flap_aft', name: 'Shearwater Aft Flap', cat: 'aero', tech: 'very_heavy', cost: 2200, mass: 1.6,
    joint: 2, tiles: true, shape: 'flap', variant: 'aft', h: 6.4, rw: 2.9, t: 0.3, attach: RADIAL, flap: { area: 15, where: 'aft' }, aRad: 0.9, tolerance: 10, maxTemp: 2300,
    desc: 'One of the ship\'s two aft flaps, the larger pair. Folding them lets the tail drop; spreading them lifts it.' },
  // ---------- Internal (not in catalog) ----------
  { id: 'pip', name: 'Pip (EVA)', cat: 'internal', tech: 'start', cost: 0, mass: 0.09,
    shape: 'pip', h: 0.9, r: 0.25, attach: STACK, command: 'eva', crew: 1, torque: 0.1, res: { evafuel: 5 },
    tolerance: 9, maxTemp: 900, drag: { top: 0.8, bottom: 0.8, side: 0.8 }, hidden: true,
    desc: 'A Pip in a pressure suit.' },
];

const DEFAULT_DRAG = { top: 0.9, bottom: 0.9, side: 0.5 };
/** Height of a capsule's straight skirt (bottom) and neck (top) around its cone; the model is drawn from these. */
export function capsuleBands(h) { return { skirt: Math.min(0.2, Math.max(0.05, h * 0.09)), neck: Math.min(0.24, Math.max(0.06, h * 0.1)) }; }
/**
 * The outline of a stack part's side as its model draws it, for parts where a straight taper from rBottom to rTop
 * would be wrong: [[y, r], ...] from bottom to top in the part's own frame (y −h/2 … h/2, unflipped), straight between
 * points. A capsule is a cylinder skirt, a cone, then a cylinder neck. null: a straight taper over the whole height.
 */
export function surfaceProfile(def) {
  if (!def || def.shape !== 'capsule' || def.variant === 'can' || def.variant === 'ogive' || !(def.h > 0)) return null;
  const { skirt, neck } = capsuleBands(def.h), y0 = -def.h / 2, y1 = def.h / 2;
  return [[y0, def.rBottom], [y0 + skirt, def.rBottom], [y1 - neck, def.rTop], [y1, def.rTop]];
}
/** Totals of the rings `lit` (indices) of a cluster engine: { n, thrust (kN, vacuum), ispVac, ispAtm, gimbal (degrees,
 *  weighted by thrust: the steering the whole cluster gets from the rings that swivel) }. */
export function ringTotals(engine, lit) {
  let n = 0, F = 0, mdot = 0, Fa = 0, g = 0;
  for (const i of lit) {
    const r = engine.rings[i], f = r.n * r.thrust;
    n += r.n; F += f; mdot += f / r.ispVac; Fa += f * r.ispAtm / r.ispVac; g += f * (r.gimbal || 0);
  }
  return { n, thrust: F, ispVac: mdot > 0 ? F / mdot : 0, ispAtm: mdot > 0 ? Fa / mdot : 0, gimbal: F > 0 ? g / F : 0 };
}
/**
 * The figures an engine part burns with now: its own (mode 0), for a cluster those of the rings its mode has lit, and
 * for a dual-cycle engine its mode's own figures over the engine's (type, prop, thrust, isp, gimbal, jet).
 */
export function engineNow(def, mode) {
  const e = def.engine;
  if (!e.modes || !mode) return e;
  const m = e.modes[mode];
  if (!m) return e;
  if (m._t) return m._t;
  if (e.rings) return (m._t = Object.freeze({ ...ringTotals(e, m.rings), type: e.type, prop: e.prop }));
  const { name, _t, ...own } = m; void name; void _t;
  const t = { ...e, ...own };
  delete t.modes;
  if (t.type !== 'jet') delete t.jet;
  return (m._t = Object.freeze(t));
}
/** The mode of a dual-cycle engine that burns as a rocket (its delta-v counts), or −1 for any other engine. */
export function rocketMode(def) {
  const e = def && def.engine;
  if (!e || !e.modes || e.rings || e.type !== 'jet') return -1;
  return e.modes.findIndex((m, i) => i > 0 && m.type && m.type !== 'jet');
}
export const PARTS = {};
for (const d of defs) {
  d.res = d.res || {};
  d.drag = d.drag || DEFAULT_DRAG;
  if (d.attach.stack) { d.rTop = d.rTop ?? d.r; d.rBottom = d.rBottom ?? d.r; }
  if (d.engine && d.engine.rings) {   // a cluster's own figures are the totals of all its rings (mode 0)
    const t = ringTotals(d.engine, d.engine.modes[0].rings);
    d.engine.thrust = t.thrust; d.engine.ispVac = t.ispVac; d.engine.ispAtm = t.ispAtm; d.engine.gimbal = t.gimbal; d.engine.count = t.n;
  }
  PARTS[d.id] = Object.freeze(d);
}
export const PART_LIST = defs.filter(d => !d.hidden);
/** Part ids that were renamed: designs and flights saved before the rename still name the old id. */
export const RENAMED_PARTS = Object.freeze({ srb_hammer: 'srb_maul', srb_spark: 'srb_flint', wing_dart: 'wing_arrow', eng_kestrel: 'eng_goshawk' });
/** The current id for a part id read from a save (renamed ids are mapped, everything else is returned as it is). */
export function currentPartId(id) { return !PARTS[id] && RENAMED_PARTS[id] ? RENAMED_PARTS[id] : id; }
/** What an engine's named propellant is made of: resource → share by mass. Methane and oxygen burn 3.6 to 1. */
export const PROP_MIX = Object.freeze({ methalox: Object.freeze({ lox: 3.6 / 4.6, ch4: 1 / 4.6 }), jetox: Object.freeze({ jet: 1 / 3.3, ox: 2.3 / 3.3 }) });
/** Mixes whose liquids may come from different tanks of the engine's section (jet fuel and oxidiser have tanks of
 *  their own). The others (methalox) burn only where one tank holds both. */
export const POOLED_MIX = Object.freeze(new Set(['jetox']));
export function partDef(id) { const d = PARTS[id]; if (!d) throw new Error('Unknown part ' + id); return d; }

// ---------------------------------------------------------------------- air ratings (docs/AERO_BREAKUP.md)
// Some parts fail in an airflow in ways a rigid-body load cannot show: thin panels flutter, thin shells buckle,
// the sway braces of a side booster give when core and booster bend differently. Those parts carry a rated
// dynamic pressure, as they carry a rated temperature and a rated impact speed. `flow`:
//   'cross'  the rating is on the part of the airflow that crosses the part's own axis (0 flying straight)
//   'open'   the rating is on the whole airflow, and applies only while the part is deployed
export const AIR_RATING = {
  solar: { q: 3000, flow: 'open' },          // an open Sunfoil panel (fixed tiles have nothing to snap off)
  solar_wing: { q: 2500, flow: 'open' }, solar_grand: { q: 2000, flow: 'open' },
  antenna: { q: 12000, flow: 'cross' },      // a whip
  antenna_dish: { q: 10000, flow: 'cross' }, antenna_bigdish: { q: 8000, flow: 'cross' },
  nose: { q: 15000, flow: 'cross' },         // a thin cone, made to meet the air point first
  fairing: { q: 12000, flow: 'cross' },      // a taller, thinner shell
  radialdec: { q: 12000, flow: 'cross' },    // the sway braces of a booster clamp (the clamp itself carries the thrust)
};
/** Air rating of a part definition: { q (Pa), flow: 'cross' | 'open' }, or null when the part has none. */
export function airRating(def) {
  if (!def) return null;
  if (def.air !== undefined) return def.air || null;
  if (def.solar && (def.solar.fixed || !(def.solar.span > 0))) return null;
  return (def.variant && AIR_RATING[def.shape + '_' + def.variant]) || AIR_RATING[def.shape] || null;
}

// ---------------------------------------------------------------------- interstage trusses
export const INTERSTAGE = { kgPerM2: 12, minKg: 3, name: 'Interstage truss' };
/** Does a part stacked on this engine's nozzle end need a truss around the engine? (Rocket engines with a bell that
 *  hangs below their mount: not jets, whose tailpipe is their body, and not solid boosters, whose casing is the wall.) */
export function wantsInterstage(def) {
  return !!(def && def.shape === 'engine' && def.attach && def.attach.stack && def.engine && def.engine.type !== 'jet' && !def.engine.rings);      // (a ring cluster has its own skirt)
}
/** Mass in kg of a lattice ring `h` tall between rims of radius r0 and r1. */
export function interstageMass(h, r0, r1) {
  const wall = Math.PI * (r0 + r1) * Math.hypot(h, r1 - r0);
  return Math.max(INTERSTAGE.minKg, Math.round(wall * INTERSTAGE.kgPerM2 * 10) / 10);
}

// Engine thrust (N) and isp (s) at ambient pressure in atmospheres (0 = vacuum, 1 = home sea level).
export function engineIsp(def, pAtm, mode = 0) { const e = engineNow(def, mode); const p = Math.min(Math.max(pAtm, 0), 4); return Math.max(e.ispVac + (e.ispAtm - e.ispVac) * p, 1); }
export function engineThrust(def, pAtm, mode = 0) { const e = engineNow(def, mode); return e.thrust * 1000 * engineIsp(def, pAtm, mode) / e.ispVac; }
