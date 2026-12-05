// Screen kit: invented travellers for sample screens. Pure (no DOM), so the Node unit tests import it directly.
// Every person is made up from short lists of common real names, places and trades drawn from many languages;
// nothing comes from any fiction. A person carries no ranking, score or standing of any kind: only who they are
// and, if they have one, a seat.
//
//   makePeople(seed, count)  -> [{ id, given, family, age, trade, home, household, seat, notes }]
//                               same seed gives the same list; seat is like "B-14" or null; household is a count;
//                               full names do not repeat within a list of a few hundred
//   PEOPLE_GIVEN, PEOPLE_FAMILY, PEOPLE_HOMES, PEOPLE_TRADES, PEOPLE_NOTES   the source lists (read-only)
import { rng, hashString } from './rng.js';

export const PEOPLE_GIVEN = Object.freeze([
  'Amara', 'Kenji', 'Sofia', 'Mateo', 'Aisha', 'Lars', 'Priya', 'Tomasz', 'Nia', 'Diego',
  'Mei', 'Oluwaseun', 'Ingrid', 'Rahul', 'Fatima', 'Yusuf', 'Hana', 'Pedro', 'Leila', 'Arjun',
  'Chiara', 'Kwame', 'Elif', 'Sven', 'Ana', 'Dmitri', 'Zainab', 'Thanh', 'Malia', 'Jonas',
  'Camila', 'Hiroshi', 'Noor', 'Tariq', 'Freya', 'Ibrahim', 'Lucía', 'Minh', 'Rosa', 'Kofi',
  'Anika', 'Emeka',
]);
export const PEOPLE_FAMILY = Object.freeze([
  'Okafor', 'Tanaka', 'García', 'Nowak', 'Haddad', 'Lindqvist', 'Sharma', 'Mensah', 'Rossi', 'Kim',
  'Nguyen', 'Silva', 'Müller', 'Yılmaz', 'Chen', 'Kowalski', 'Abebe', 'Fernández', 'Sato', 'Patel',
  'Hansen', 'Moreau', 'Kaya', 'Banerjee', 'Osei', 'Popescu', 'Santos', 'Novak', 'Park', 'Dlamini',
  'Hoang', 'Jensen', 'Rahman', 'Costa', 'Takahashi', 'Adeyemi', 'Byrne', 'Petrov', 'Wong', 'Larsen',
  'Mwangi', 'Reyes',
]);
export const PEOPLE_HOMES = Object.freeze([
  'Lagos', 'Hokkaido', 'Lower Saxony', 'Kerala', 'Patagonia', 'Ontario', 'Andalusia', 'Queensland', 'Nairobi', 'Lima',
  'Kraków', 'Manila', 'Tasmania', 'Yucatán', 'Accra', 'Porto', 'Gujarat', 'Minas Gerais', 'Dakar', 'Montréal',
  'Tbilisi', 'Busan', 'Hanoi', 'Valparaíso', 'Auckland', 'Glasgow', 'Bergen', 'Izmir', 'Marrakesh', 'Addis Ababa',
  'Kyoto', 'Sichuan', 'Jalisco', 'Winnipeg', 'Galway', 'Cusco', 'Zanzibar', 'Bavaria', 'Java', 'Punjab',
]);
export const PEOPLE_TRADES = Object.freeze([
  'nurse', 'welder', 'teacher', 'hydrologist', 'electrician', 'baker', 'pharmacist', 'carpenter', 'bus driver', 'agronomist',
  'radiographer', 'plumber', 'librarian', 'machinist', 'midwife', 'surveyor', 'cook', 'dentist', 'mechanic', 'translator',
  'accountant', 'paramedic', 'beekeeper', 'stonemason', 'software tester', 'vet', 'tailor', 'geologist', 'sound engineer',
  'crane operator', 'fisher', 'social worker', 'optician', 'potter', 'glazier', 'farmer', 'pilot', 'architect',
]);
export const PEOPLE_NOTES = Object.freeze([
  'Travels with a guide dog.', 'Needs a lower bunk.', 'Vegetarian meals.', 'Speaks four languages.', 'Brings a cello.',
  'Allergic to peanuts.', 'Takes daily medication; supply packed.', 'First time flying.', 'Wears hearing aids.',
  'Has volunteered for galley shifts.', 'Prefers an aisle seat.', 'Carries a sewing kit.', 'Night-shift sleeper.',
  'Uses a wheelchair; ramp access noted.', 'Keeps a seed collection.', 'Trained in first aid.',
]);

const PEOPLE_SEAT_ROWS = 'ABCDEFGH';

export function makePeople(seed, count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const r = rng(typeof seed === 'string' ? hashString(seed) : (seed >>> 0) ^ 0x51ed27);
  const tag = (typeof seed === 'string' ? hashString(seed) : seed >>> 0).toString(36).slice(-3).padStart(3, '0');
  const usedSeats = new Set(), usedNames = new Set();
  const out = [];
  for (let i = 0; i < n; i++) {
    const age = peopleAge(r);
    let trade;
    if (age < 5) trade = 'preschool';
    else if (age < 18) trade = 'school';
    else if (age >= 70) trade = 'retired ' + r.pick(PEOPLE_TRADES);
    else trade = r.pick(PEOPLE_TRADES);
    let seat = null;
    if (!r.chance(0.3)) {
      for (let tries = 0; tries < 50 && !seat; tries++) {
        const s = PEOPLE_SEAT_ROWS[r.int(0, PEOPLE_SEAT_ROWS.length - 1)] + '-' + String(r.int(1, 40)).padStart(2, '0');
        if (!usedSeats.has(s)) { usedSeats.add(s); seat = s; }
      }
    }
    const notes = [];
    const k = r.int(0, 2);
    for (let j = 0; j < k; j++) { const note = r.pick(PEOPLE_NOTES); if (!notes.includes(note)) notes.push(note); }
    let given = r.pick(PEOPLE_GIVEN), family = r.pick(PEOPLE_FAMILY);
    for (let tries = 0; tries < 20 && usedNames.has(given + ' ' + family); tries++) family = r.pick(PEOPLE_FAMILY);
    usedNames.add(given + ' ' + family);
    out.push({
      id: `t${tag}-${String(i + 1).padStart(4, '0')}`,
      given,
      family,
      age,
      trade,
      home: r.pick(PEOPLE_HOMES),
      household: r.int(1, 6),
      seat,
      notes: notes.join(' '),
    });
  }
  return out;
}

// Ages spread over a whole population: more working-age adults, some children, some elders.
function peopleAge(r) {
  const band = r.next();
  if (band < 0.18) return r.int(1, 17);
  if (band < 0.82) return r.int(18, 69);
  return r.int(70, 95);
}
