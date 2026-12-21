// Starwright — "What's New": the list of what each release added, and the pop-up that shows it.
//
// A returning player sees it once when something has been added since their last visit: the last RECENT_DAYS days
// that anything shipped (more when they have been away longer), newest first, with what they have not seen marked
// "New". They dismiss it (Got it, Enter, Esc or a click outside) and are on the title menu. The title menu's
// "What's New" entry opens the whole list at any time.
// Somebody opening the game for the first time is not interrupted: the list is marked as seen and nothing is shown.
//
// ADDING AN ENTRY (every pull request that changes what a player sees or does should add one):
//   put a new object at the TOP of RELEASES. That is the whole job; nothing else needs touching.
//     id     a short name nobody has used before ('reusable-boosters'). Never change or reuse one: the browser
//            remembers the newest id it has shown, and that is how it knows what a player has not seen yet.
//     date   the day it reaches `main`, as 'YYYY-MM-DD'. Entries are shown grouped by day, so a "release" is one
//            day's entries. Newest first: a date may not be later than the one above it.
//     title  a few words, no full stop.
//     text   one or two plain sentences saying what the player will notice. [label](https://…) is a link.
//            No other markup and no long dashes (tests/unit/whatsnew.test.js checks all of this).
//
//   RELEASES                     the entries, newest first
//   unseen(seenId, list)         the entries newer than the one with that id (all of them when the id is unknown)
//   recent(seenId, list, days)   what the pop-up lists: the newest `days` days, and every day with something unseen
//   groupByDay(list)             [{ date, label, entries }] in the order given
//   openWhatsNew(app, opts)      opens the list; opts.entries = which (default all), opts.fresh = the entries to
//                                mark "New"; resolves when it is closed
//   installWhatsNew(app)         adds app.whatsNew = { open, auto, note, entries, latest }
//   app.whatsNew.auto()          the once-per-release pop-up: called after the title menu is up (js/main.js)
// Address switches: ?whatsnew=1 shows the pop-up whether or not anything is new, ?whatsnew=0 keeps it away.
// Test hooks: .sw-whatsnew (the list), [data-day="YYYY-MM-DD"] (a day), [data-entry="<id>"] (an entry; .new when
// marked New), .wn-count (the "3 new since your last visit" line).
import { el, showModal } from './dom.js';

export const SEEN_KEY = 'starwright.whatsnew.v1';
const REPO_URL = 'https://github.com/jsmith0475/Starwright';
/** How many days of releases the pop-up lists (a day is a day on which something shipped). */
export const RECENT_DAYS = 6;

export const RELEASES = [
  { id: 'petrel-dual-cycle', date: '2026-12-21', title: 'Petrel: a jet and a rocket in one',
    text: 'The Petrel Dual-Cycle Engine (Faster Than Sound) breathes air up to Mach 5 on jet fuel alone, then at a press of = carries on as a rocket through the same four bells, burning jet fuel with oxidiser. New Jet Fuel and Oxidiser Canisters hold the two, in separate tanks if you like, and every other engine and tank is unchanged.' },
  { id: 'capsule-cone-fit', date: '2026-12-21', title: 'A snug fit on capsules, and a whole Pressure Gauge',
    text: 'Parts on a capsule now lie at the angle of its cone as drawn (they were a few degrees too upright), stand straight on its skirt and neck, and turn to match when you slide them from one onto the other. The Pressure Gauge\'s dial is joined to its mounting plate again instead of floating in front of it.' },
  { id: 'surface-parts-flush', date: '2026-12-21', title: 'Parts lie flush on a capsule\'s cone',
    text: 'A part put on a tapered surface, such as the cone of a capsule, used to stand straight out. It now lies flush, and keeps any tilt you give it on top of that. Dragging it up or down with the move tool slides it along the cone, so it stays on the surface.' },
  { id: 'bug-hunt-fixes-3', date: '2026-12-05', title: 'Antenna range counts',
    text: 'Sending science home now needs a link: the craft must be within reach of its own dish or of the Tracking Station, so the bigger dishes and the station upgrades matter far from Verda. The Structure readout counts burn-out for methane engines, and Shearwater\'s long tank and engine cluster have heavier end rings to carry it. Landing on the smallest worlds no longer drifts into rising ground.' },
  { id: 'bug-hunt-fixes-2', date: '2026-12-05', title: 'Smaller faults put right',
    text: 'Fast warp waits for a capsule still coming down nearby. Guidance lets go when a craft loses control. The tower refuses a second booster, rescue contracts stop reusing names, and engines mirrored round three or more side tanks sit straight. A scenario waits behind its brief, Cmd shortcuts no longer move the throttle, and the map\'s burn time follows the rocket equation.' },
  { id: 'bug-hunt-fixes-1', date: '2026-12-05', title: 'Burns that finish, and flights that are saved',
    text: 'Fly the next maneuver now finishes long burns on weak engines and no longer overshoots when a stage runs out part way. Dropping a stage on the ground leaves the rest of the craft where it stood. In the map, Backspace only deletes the maneuver and Shift leaves the throttle alone. A flight is saved every minute and when the tab closes, flags stay planted, and stored science is paid in full.' },
  { id: 'physics-audit-fixes', date: '2026-11-25', title: 'Spins that hold, and the right air on every world',
    text: 'Free spins now hold steady instead of growing until a craft breaks apart, small capsules turn as their real weight allows, and engines feel each world\'s true air pressure. Time warp no longer flies through a moon it was about to meet, the heat readout shows the hottest part, wings drag more past the speed of sound, and the landing predictor counts folded wings and flaps.' },
  { id: 'craft-collide', date: '2026-11-24', title: 'Craft bump into each other',
    text: 'Two craft can no longer pass through each other. A gentle touch pushes them apart, sharing the push by their masses, and a fast one breaks parts off or destroys them. Docking ports still latch as before, and stages that have just separated are left to drift apart.' },
  { id: 'solid-space-centre', date: '2026-11-24', title: 'The space centre is solid',
    text: 'Buildings, lightning masts, the service tower, the propellant tanks and the launch mount under the pad are now solid. A rocket that falls back onto the pad lands on its mount, a craft that flies into a building is stopped against the wall, and a fast hit breaks parts off or destroys it, by the same rules as hitting the ground.' },
  { id: 'solid-tower', date: '2026-11-24', title: 'The catch tower is solid steel',
    text: 'The tower column and its catch arms are now solid. A rocket that drifts into them is stopped, a fast hit breaks parts off, and a hard one destroys it. Returning boosters and ships now come in on the side away from the tower, stand upright before the hover and lean only a few degrees, so they no longer swing across the mount. The arms wait for the ship\'s aft flaps to pass before closing.' },
  { id: 'wings-at-speed', date: '2026-11-24', title: 'Wings and fins feel the speed of sound',
    text: 'Above Mach 1 a wing or fin now loses lift and pays more drag for what it keeps, as supersonic theory says: at Mach 5 a fin has half its low-speed grip. The Lattice Vane chokes for a moment as it passes Mach 1. A fin hidden behind the hull at a steep angle loses its bite. Slower than Mach 0.7 nothing has changed. Science chapter 10 has the formulas.' },
  { id: 'shearwater-close-up', date: '2026-11-24', title: 'Shearwater up close',
    text: 'Under the booster and the ship the many small flames now merge into one long flame sized by the thrust being made. The tower service arm rests on the hull until the engines light, and two docked Flank Ports are joined by a collar with latches that frosts over while propellant flows.' },
  { id: 'ship-belly-return', date: '2026-11-24', title: 'Shearwater comes home on its belly',
    text: 'The ship now returns from orbit: it falls flat on its belly with four flaps steering, flips upright near 3 km and is caught by the tower arms. Try the new scenario Belly First, pick Return to the tower in the Autopilot panel, or hold it yourself with the new BELLY button in the SAS row.' },
  { id: 'pad-mount-and-arms', date: '2026-11-24', title: 'A launch mount, hold-downs and arms that reach',
    text: 'A rocket on the pad no longer rests on its engine bell. It stands on a launch mount fitted to it, held by clamps on the rim above the engine, with the bell hanging free over the flame opening. The tower\'s arms now end on the hull, with a white room at the capsule. The arms swing clear when the engines light and the clamps let go at lift-off. The pad\'s pipes are round, flanged and connected at both ends.' },
  { id: 'parts-joined-up', date: '2026-11-24', title: 'Struts, hoses and solar wings that fit',
    text: 'Brace Struts and Sip Fuel Lines are made to length to the booster they face, up to 4 m away, and a strut braces exactly what it is drawn touching. Folding solar wings and fans now turn on their booms to face the sun, and the rover and close-up rocks are sharper.' },
  { id: 'solid-boulders', date: '2026-11-24', title: 'Boulders are solid',
    text: 'Rovers, landers and Pips no longer pass through boulders. A wheel rolls over a low stone and is stopped by a tall one, a leg that comes down on a rock stands on it, and hitting one fast breaks things. The landing autopilot avoids ground with a boulder on it, and the rover cruise control steers round them.' },
  { id: 'drogue-parachutes', date: '2026-11-24', title: 'Drogues, and parachutes with real limits',
    text: 'Every main parachute pack now carries a small drogue. It comes out first, as fast as Mach 3, and slows the craft until the main can open below Mach 0.4, so Hopper I comes home at 4 g where it used to take 18. Lines are as strong as real ones, and a craft far too heavy for its parachute will tear it. After touchdown or splashdown the canopy no longer vanishes: it topples over and settles beside the craft.' },
  { id: 'splashdown-spray-foam', date: '2026-11-24', title: 'A splashdown that looks like one',
    text: 'A capsule that comes down in the sea now throws up a crown of spray that falls back, and a ring of foam runs out over the water and breaks up. Foam washes round the hull at the waterline for as long as it floats. Once it has settled it rides a slow swell, rising and tilting a little, instead of sitting as still as if it stood on rock.' },
  { id: 'reentry-glow', date: '2026-11-24', title: 'A re-entry glow without the hard edge',
    text: 'The glow of re-entry used to be a smooth cone with a hard-rimmed disc at its widest ring. It is now a hot layer on the face that meets the air and a streaked tail that thins and tears away, with no outline. The Entry box also had a row so long it pushed its numbers off the edge; that is now two rows, So far and Ablator lost.' },
  { id: 'autopilot-time-in-hand', date: '2026-11-24', title: 'Braking burns with time in hand',
    text: 'The landing autopilot now gives itself time. A lander with a strong engine over a small world used to start braking six seconds before the hover; the burn now lasts 20 seconds where the engine allows, with more than half the thrust in hand. Every guidance burn also now waits until the ship has turned to face the right way before the engine lights.' },
  { id: 'heating-by-shape', date: '2026-11-24', title: 'Heat that knows the shape of your ship',
    text: 'Re-entry heating now works part by part. Small parts out in the stream get hottest, wide blunt ones run cooler, and anything in a heat shield\'s shadow is safe. Skins warm and cool by a real heat balance, and the air can no longer heat a part past its own temperature. The Entry box names the hottest part and keeps the record of the entry. Settings can switch heating to its true physical strength.' },
  { id: 'entry-trim-bank', date: '2026-11-24', title: 'Steer a capsule home with lift',
    text: 'Capsules have a new switch, Entry trim. It shifts ballast so the capsule rests at 18 degrees to the air and lifts. A new hold, Bank hold, lets the roll keys turn that lift: up for a gentler, longer entry, down for a shorter, harder one. An Entry box on the flight screen shows bank, lift, heating and the peaks ahead, and the map now draws the path through the air to where you come down.' },
  { id: 'true-parachutes', date: '2026-11-24', title: 'Parachutes at their true size, on real lines',
    text: 'A parachute is now as big as its drag says: 22 m across on 33 m lines, and every line ends on the skirt. The canopy is its own body in the air, so the capsule swings under it. It comes out as a narrow sock, fills over six seconds, then opens fully 900 m above the ground. Each parachute has a line strength: it waits while opening would break its lines.' },
  { id: 'orbital-refuelling', date: '2026-11-23', title: 'Refuelling in orbit',
    text: 'Shearwater now carries a Flank Port on its side. In the new scenario Topping Up it docks side by side with the depot Deepwell and takes on 93 tonnes of oxygen and methane in five minutes. Liquid in free fall floats about in its tank, so the pump only draws while thrusters push gently along the stack. Stop the push and the flow stops.' },
  { id: 'autopilot-reads-terrain', date: '2026-11-23', title: 'The landing autopilot looks at the ground',
    text: 'Land here now reads the terrain. From orbit it waits for ground the lander can stand on, the braking burn keeps clear of hills, and at the hover it flies across to the nearest level spot before it sets down. It warns you when nothing in reach is fit. In 288 test landings on the twelve airless worlds the old autopilot left 212 landers standing; this one left all 288.' },
  { id: 'catch-tower', date: '2026-11-23', title: 'A tower that catches the booster',
    text: 'The Catch Tower stands north-west of the launch pad, and Shearwater now launches from its mount. Fly with the ascent assist and the booster turns round, flies back on 13 engines, hovers on 3 and settles its two pins onto the tower\'s arms about five minutes after lift-off. The ship goes on to orbit. Press \\ to watch the catch. Miss the arms and the game says by how much.' },
  { id: 'shape-at-speed', date: '2026-11-23', title: 'Shape matters above the speed of sound',
    text: 'Above Mach 1.5 the air now presses on the real shape of every part. A pointed rocket has less drag at speed, and a blunt capsule has more and slows higher up. A capsule held at an angle lifts, a stage behind a wide heat shield is sheltered, and a long rocket coasting fast should keep its nose into the wind. Below Mach 0.7 nothing has changed. The mathematics is in the science reference, chapter 10.' },
  { id: 'shearwater-rocket', date: '2026-11-23', title: 'Shearwater: 39 engines on methane and oxygen',
    text: 'A new stock rocket modelled on SpaceX\'s Starship at five-eighths size, with 33 engines under the booster and 6 under the ship. It burns methane and liquid oxygen from separate gauges, and = chooses which rings of engines burn. The ship lights its engines before the staging ring lets go. It reaches orbit 44% full; the propellant depot comes next.' },
  { id: 'true-speed-of-sound', date: '2026-11-23', title: 'A true speed of sound on every world',
    text: 'The game now flies on a true Mach number. Each world has its own gas and its own temperature with height, so sound is slower in cold thin air: 303 m/s on Verda\'s ground, 262 m/s at 10 km. Rockets meet the sound barrier a little sooner and a little lower than before. The top of every atmosphere now fades out smoothly in place of a hard edge. This is the first step of the re-entry work.' },
  { id: 'three-piece-separation', date: '2026-11-23', title: 'Separation leaves three pieces',
    text: 'A stack separator now fires at both ends. Stage and you get three pieces: the upper stage goes on, the stage below falls away with a clean top, and half a second later the ring with its lattice is thrown clear sideways as a piece of its own. A booster that flies home no longer carries the ring down with it. Side-booster clamps work as before.' },
  { id: 'folding-legs', date: '2026-11-23', title: 'Booster legs that fold',
    text: 'The new Heron Folding Leg is made for a booster that comes back. It lies flat against the tank on the pad and for the whole flight up and down, then swings out 60 m above the ground, a few seconds before touchdown, and the stage stands on a wide stance. Mount four low on the last tank. G still lowers and raises them by hand.' },
  { id: 'return-pad-barge', date: '2026-11-22', title: 'A Return Pad and a barge at sea',
    text: 'A booster flying back now has two places to land. The Return Pad is a marked concrete pad 600 m north of the launch pad. The barge Patient Tide is a steel deck anchored 40 km out to sea: hop to the booster, open Guidance and choose Land on the barge. Its deck is solid and its edge is real, and the map marks both sites.' },
  { id: 'booster-return', date: '2026-11-22', title: 'Boosters that fly back and land',
    text: 'Give your first stage a guidance ring, grid fins and landing legs, and launch with the ascent assist. It lets the booster go early with enough propellant to come home, and the booster flips, burns back, steers on its fins and lands on its legs beside the pad while the upper stage goes on to orbit. Press \\ to watch it or take over.' },
  { id: 'booster-flies-on', date: '2026-11-22', title: 'A dropped booster keeps flying',
    text: 'Put a guidance ring on your first stage and it is no longer thrown away at separation: it flies on under full physics however far away it gets. Press \\ to hop between the booster and the upper stage. The ascent assist keeps flying the upper stage to orbit while you fly the booster down. Landing guidance comes next.' },
  { id: 'menu-groups', date: '2026-11-22', title: 'A tidier front menu',
    text: 'The front menu is sorted into four groups: Play, Learn and tour, Options and About. Each entry has its own small picture, the arrow keys walk the list, and deleting a saved game is now the small bin beside Continue.' },
  { id: 'worlds-1', date: '2026-11-22', title: 'Worlds with ground of their own',
    text: 'Stand on any world and the ground is its own: craters down to a hand\'s width on Pell, broken ice plates on Brim and Ost, a dark crust with glowing cracks on Sear\'s lava sea, wind ripples and cracked mud on Rusk. Each world has its own kinds of rock, and Verda, Marn and Rusk have a high thin layer of cloud or dust. It is drawn detail: wheels and legs stand where they did.' },
  { id: 'whats-new', date: '2026-11-22', title: "What's New",
    text: 'This list. It appears once when there is something you have not seen, and it is always on the main menu.' },
  { id: 'science-aero', date: '2026-11-22', title: 'Science: aerodynamics, structure and breakup',
    text: 'The Science reference on the main menu has three new chapters: how the game works out the air on every part and why a rocket weathervanes, the loads in the structure, and aerodynamic breakup. A new calculator gives the air load in a turn.' },
  { id: 'new-trailer', date: '2026-11-22', title: 'A new trailer',
    text: `The trailer and screenshots on the project page were recorded again from the current game: [github.com/jsmith0475/Starwright](${REPO_URL}#readme).` },
  { id: 'breakup-clips', date: '2026-11-22', title: 'See it break',
    text: `The project page has a new Aerodynamics section and a 27-second clip of a stack snapping and a rocket being stripped by the airflow: [github.com/jsmith0475/Starwright](${REPO_URL}#readme).` },
  { id: 'fallen-lander', date: '2026-11-21', title: 'A lander that falls over stays where it fell',
    text: 'A lander on its side used to sink a little into the ground and creep downhill for ever. It now lies on the surface and comes to rest.' },
  { id: 'aero-breakup', date: '2026-11-21', title: 'Aerodynamic breakup',
    text: 'A rocket that flips or tumbles in thick air now sheds parts: fins and wings fold at the root, and antennas, open solar panels, nose cones and fairings are torn off above the air pressure they are rated for. A clean climb loses nothing. Part cards in the assembly building show each air limit.' },
  { id: 'structure', date: '2026-11-21', title: 'Structural dynamics',
    text: 'Every joint between two parts now carries a real load, bends under it and breaks if it stays over its limit. The assembly building reports the weakest joints before you launch, and the flight screen has a Structure read-out. Brace struts share the load.' },
  { id: 'landing-legs', date: '2026-11-21', title: 'Landing legs with real suspension',
    text: 'Each leg is its own spring and damper with a stroke you can see close on touchdown, and a landing that is too hard breaks it. Landers no longer freeze the moment they touch the ground.' },
  { id: 'trees', date: '2026-11-21', title: 'Trees and grass from real scans',
    text: 'Tree crowns are built from scans of real leaves, conifer boughs and bark, and the grass is finer and denser.' },
  { id: 'realism-3', date: '2026-11-21', title: 'A more real-looking world',
    text: 'Soft contact shadows, rockets that reflect the sky and ground around them, terrain that no longer repeats in rows, part-buried boulders, and a sea that deepens away from the shore.' },
  { id: 'about', date: '2026-11-20', title: 'An About screen',
    text: 'The main menu has an About entry: what Starwright is, the story of the game that inspired it, and a plain account of how this one was made.' },
  { id: 'launch', date: '2026-11-20', title: 'Starwright goes public',
    text: `The first public release: build a rocket, fly it to orbit with real orbital mechanics, and go on to the moons and the other worlds. Free, open source, and playable in the browser. The source is at [github.com/jsmith0475/Starwright](${REPO_URL}).` },
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2026-11-22' → '22 November 2026' (no Date object: a date string must not shift with the time zone). */
export function dayLabel(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(date);
}

/** The entries newer than the one a player last saw. An id that is not in the list (or none) means all of them. */
export function unseen(seenId, list = RELEASES) {
  const i = list.findIndex(e => e.id === seenId);
  return i < 0 ? list.slice() : list.slice(0, i);
}

/**
 * What the pop-up lists: every entry of the newest `days` days, and of any older day that still has something the
 * player has not seen. So there is always some history to read, and nothing new is ever left out.
 */
export function recent(seenId, list = RELEASES, days = RECENT_DAYS) {
  const dates = [...new Set(list.map(e => e.date))];
  const fresh = unseen(seenId, list);
  let cut = dates[Math.min(days, dates.length) - 1];
  if (fresh.length && fresh[fresh.length - 1].date < cut) cut = fresh[fresh.length - 1].date;
  return list.filter(e => e.date >= cut);
}

/** Entries → [{ date, label, entries }], keeping their order. */
export function groupByDay(list = RELEASES) {
  const days = [];
  for (const e of list) {
    let d = days[days.length - 1];
    if (!d || d.date !== e.date) days.push(d = { date: e.date, label: dayLabel(e.date), entries: [] });
    d.entries.push(e);
  }
  return days;
}

function readSeen() { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } }
function writeSeen(id) { try { localStorage.setItem(SEEN_KEY, id); } catch { /* private mode: it will show again next time */ } }

const CSS = `
.sw-modal.sw-whatsnew-modal { width: min(640px, 100%); max-height: min(720px, 100%); display: flex; flex-direction: column; }
.sw-modal.sw-whatsnew-modal .sw-modal-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 28px 8px; }
.sw-whatsnew > section { margin: 0 0 16px; }
.sw-whatsnew h3 { margin: 0 0 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--sw-teal); }
.sw-whatsnew .wn-entry { margin: 0 0 11px; }
.sw-whatsnew .wn-entry b { display: block; margin-bottom: 2px; font-size: 15px; color: var(--sw-text); }
.sw-whatsnew .wn-entry p { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--sw-dim); }
.sw-whatsnew a { color: var(--sw-teal); }
.sw-whatsnew .wn-count { margin: 0 0 14px; font-size: 13.5px; color: var(--sw-text); }
.sw-whatsnew .wn-entry.new { margin-left: -12px; padding-left: 10px; border-left: 2px solid var(--sw-teal); }
.sw-whatsnew .wn-entry .wn-new { display: inline-block; margin-left: 8px; padding: 1px 7px; border-radius: 8px; vertical-align: 2px;
  font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #06231f; background: var(--sw-teal); }
`;
let cssDone = false;
function addCss() {
  if (cssDone || typeof document === 'undefined') return;
  cssDone = true;
  document.head.appendChild(el('style', { text: CSS }));
}

/** Text → child nodes, with [label](https://…) turned into links. */
function inline(text) {
  const out = [];
  const re = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(el('a', { text: m[1], attrs: { href: m[2], target: '_blank', rel: 'noopener noreferrer' } }));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Opens the list. opts.entries: which entries (default: all of them); opts.fresh: the ones to mark "New". Resolves when it is closed. */
export function openWhatsNew(app, { entries = RELEASES, fresh = [] } = {}) {
  addCss();
  const isNew = new Set(fresh.map(e => e.id));
  const body = el('div', { class: 'sw-whatsnew' },
    isNew.size && isNew.size < entries.length ? el('p', { class: 'wn-count', text: `${isNew.size} new since your last visit, marked below.` }) : null,
    ...groupByDay(entries).map(d =>
      el('section', { attrs: { 'data-day': d.date } }, el('h3', { text: d.label }),
        ...d.entries.map(e => el('div', { class: 'wn-entry' + (isNew.has(e.id) ? ' new' : ''), attrs: { 'data-entry': e.id } },
          el('b', {}, e.title, isNew.has(e.id) ? el('span', { class: 'wn-new', text: 'New' }) : null), el('p', {}, ...inline(e.text)))))));
  return showModal({ title: "What's new in Starwright", body, class: 'sw-whatsnew-modal', cancelValue: false, buttons: [{ label: 'Got it', value: true, kind: 'primary' }] });
}

/** Adds app.whatsNew (the title menu looks for it; js/main.js calls auto() once the menu is up). */
export function installWhatsNew(app) {
  const latest = RELEASES.length ? RELEASES[0] : null;
  const flag = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('whatsnew') : null;
  app.whatsNew = {
    entries: RELEASES, latest,
    /** The small print on the menu entry: the day of the newest entry ('22 November'). */
    note: () => (latest ? dayLabel(latest.date).replace(/ \d{4}$/, '') : ''),
    open: () => { if (latest) writeSeen(latest.id); return openWhatsNew(app); },
    /** The once-per-release pop-up. Resolves true when it was shown (after it is closed), false when there was nothing to show. */
    auto() {
      if (!latest || flag === '0') return Promise.resolve(false);
      const seen = readSeen();
      const returning = !app.firstVisit;      // js/main.js: was anything of Starwright stored when the page opened?
      const fresh = unseen(seen);
      // Marked as seen the moment it is shown: it never comes up twice for the same release.
      writeSeen(latest.id);
      if (flag !== '1' && (!returning || !fresh.length)) return Promise.resolve(false);
      return openWhatsNew(app, { entries: recent(seen), fresh }).then(() => true);
    },
  };
  return app.whatsNew;
}
