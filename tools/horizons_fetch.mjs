// Regenerate tests/verify/fixtures/horizons_ss_2026.json from the NASA/JPL Horizons API.
//
//   node tools/horizons_fetch.mjs [--out tests/verify/fixtures/horizons_ss_2026.json]
//
// Needs network access to ssd.jpl.nasa.gov (the cloud test machines are blocked from it; the committed fixture was
// fetched from a desktop browser with the same queries). States are geometric, Solar System Barycentre centred,
// ecliptic and mean equinox of J2000 (ICRF), TDB, km and km/s, from DE441. GM values are DE440's, as published on
// https://ssd.jpl.nasa.gov/astro_par.html (Park et al. 2021, AJ 161:105).
import { writeFileSync } from 'node:fs';

const BODIES = { sun: '10', mercury: '199', venus: '299', earth: '399', moon: '301', mars_bary: '4', jupiter_bary: '5',
  saturn_bary: '6', uranus_bary: '7', neptune_bary: '8', pluto_bary: '9' };
const GM = { sun: 132712440041.279419, mercury: 22031.868551, venus: 324858.592, earth: 398600.435507, moon: 4902.800118,
  mars_bary: 42828.375816, jupiter_bary: 126712764.1, saturn_bary: 37940584.8418, uranus_bary: 5794556.4,
  neptune_bary: 6836527.10058, pluto_bary: 975.5 };
// compare epochs: index into the 60-day series (1, 2, 5, 10 years) and the 1826-day series (25, 50, 100 years)
const PICK = [['short', 0], ['short', 6], ['short', 12], ['short', 30], ['short', 60], ['long', 5], ['long', 10], ['long', 20]];

const url = (id, start, stop, step) => 'https://ssd.jpl.nasa.gov/api/horizons.api?format=json' +
  `&COMMAND='${id}'&EPHEM_TYPE=VECTORS&CENTER='500@0'&REF_PLANE=ECLIPTIC&REF_SYSTEM=ICRF&VEC_TABLE=2&CSV_FORMAT=YES` +
  `&OUT_UNITS=KM-S&TIME_TYPE=TDB&START_TIME='${start}'&STOP_TIME='${stop}'&STEP_SIZE='${step}'&OBJ_DATA=NO`;
const parse = text => text.split('$$SOE')[1].split('$$EOE')[0].trim().split('\n')
  .map(l => { const c = l.split(',').map(x => x.trim()); return [+c[0], +c[2], +c[3], +c[4], +c[5], +c[6], +c[7]]; });

const args = process.argv.slice(2);
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'tests/verify/fixtures/horizons_ss_2026.json';
const bodies = {};
let epochs = null;
for (const [name, id] of Object.entries(BODIES)) {
  const series = {};
  for (const [k, start, stop, step] of [['short', '2026-01-01', '2036-01-01', '60d'], ['long', '2026-01-01', '2126-01-01', '1826d']]) {
    const r = await fetch(url(id, start, stop, step));
    if (!r.ok) throw new Error(`Horizons ${name}: HTTP ${r.status}`);
    series[k] = parse((await r.json()).result);
    await new Promise(res => setTimeout(res, 300));
  }
  epochs = epochs || PICK.map(([s, i]) => series[s][i][0]);
  bodies[name] = { id, state0: series.short[0].slice(1).map(x => +x.toPrecision(16)),
    pos: PICK.slice(1).map(([s, i]) => series[s][i].slice(1, 4).map(x => +x.toPrecision(14))), gm_km3s2: GM[name] };
  console.error(`${name}: ok`);
}
writeFileSync(out, JSON.stringify({
  source: `NASA/JPL Horizons API (DE441), fetched ${new Date().toISOString().slice(0, 10)}. Solar System Barycenter centre, ecliptic and mean equinox of J2000 (ICRF), TDB, km and km/s. Bodies 10,199,299,399,301 and system barycentres 4-9. GM values (km^3/s^2) from DE440 as listed on https://ssd.jpl.nasa.gov/astro_par.html (Park et al. 2021, AJ 161:105). Regenerate with tools/horizons_fetch.mjs.`,
  units: { pos: 'km', vel: 'km/s', gm: 'km^3/s^2', epoch: 'JD TDB' },
  epoch0_jd_tdb: epochs[0], compare_epochs_jd_tdb: epochs.slice(1), bodies,
}, null, 1));
console.error(`wrote ${out}`);
