#!/usr/bin/env node
// Bake an n-body ephemeris of Starwright's own system (every body of js/core/bodies.js, convention-C1 initial
// conditions) and write it as JSON (EphemerisTable.toJSON: float64 samples as base64).
//
//   node tools/bake_ephemeris.mjs --years 1 --out /tmp/ephemeris.json [--h 360] [--sample 1800]
//                                 [--scheme yoshida6] [--t0 0]
//
// years are Julian (365.25 d). h is the largest integration step (s), sample the largest sample spacing (s).
// Prints wall time, size, and the largest relative energy and angular-momentum errors seen at the samples.
import { writeFileSync } from 'node:fs';
import { SYSTEM } from '../js/core/bodies.js';
import { systemFromGame } from '../js/core/nbody/initial.js';
import { bakeEphemeris } from '../js/core/nbody/ephemeris.js';

const YEAR = 365.25 * 86400;

function parseArgs(argv) {
  const o = { years: 1, out: null, h: 360, sample: 1800, scheme: 'yoshida6', t0: 0 };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--help' || a === '-h') { o.help = true; continue; }
    if (!a.startsWith('--')) throw new Error(`unexpected argument '${a}'`);
    const key = a.slice(2), val = argv[++k];
    if (!(key in o)) throw new Error(`unknown option --${key}`);
    if (val === undefined) throw new Error(`--${key} needs a value`);
    o[key] = key === 'out' || key === 'scheme' ? val : Number(val);
    if (typeof o[key] === 'number' && !Number.isFinite(o[key])) throw new Error(`--${key}: not a number`);
  }
  return o;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help || !opts.out) {
  console.log('usage: node tools/bake_ephemeris.mjs --years N --out file.json [--h 360] [--sample 1800] [--scheme yoshida6] [--t0 0]');
  process.exit(opts.help ? 0 : 1);
}

const t0 = opts.t0, t1 = t0 + opts.years * YEAR;
// JSON of the table is ~4/3 of the raw float64 bytes; V8 strings stop at about 5e8 characters
const n = SYSTEM.bodies.length;
const estimate = (Math.ceil((t1 - t0) / opts.sample) + 1) * n * 6 * 8;
if (estimate * 4 / 3 > 4.5e8) {
  console.error(`table would be ${(estimate / 1e6).toFixed(0)} MB raw (${(estimate * 4 / 3e6).toFixed(0)} MB as JSON): too big for one JSON string. Use fewer --years or a larger --sample.`);
  process.exit(2);
}

const sys = systemFromGame(SYSTEM, t0);
console.log(`baking ${n} bodies, ${opts.years} yr (${(t1 - t0).toExponential(4)} s), scheme ${opts.scheme}, h <= ${opts.h} s, sample <= ${opts.sample} s`);
const table = bakeEphemeris(sys, { t0, t1, h: opts.h, sampleDt: opts.sample, scheme: opts.scheme });
const t = Date.now();
const json = JSON.stringify(table);
writeFileSync(opts.out, json);
const s = table.stats;
console.log(`integrated ${s.steps} steps of ${table.meta.h.toFixed(3)} s in ${(s.wallMs / 1000).toFixed(2)} s`);
console.log(`samples: ${table.count} every ${table.dt.toFixed(3)} s; raw ${(table.byteSize / 1e6).toFixed(2)} MB, JSON ${(json.length / 1e6).toFixed(2)} MB (${json.length} bytes) written to ${opts.out} in ${((Date.now() - t) / 1000).toFixed(2)} s`);
console.log(`max |dE/E| = ${s.energyDriftMax.toExponential(3)}, max |dL|/|L| = ${s.angMomDriftMax.toExponential(3)} (at the samples)`);
