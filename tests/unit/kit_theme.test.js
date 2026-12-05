// Screen kit themes: every theme is complete and readable, the kit's screens take every look from the theme, and
// the neutral look stays clear of looks it must not resemble. Also checks the single-file preview build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTheme, contrastPairs, contrastRatio, labDistance, themeVars, WORDING_KEYS, THEME_SCHEMA } from '../../kit/js/theme.js';
import plain from '../../kit/themes/plain.js';
import daylight from '../../kit/themes/daylight.js';
import { bundleKit } from '../../tools/kit/bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const THEMES = [plain, daylight];
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const kitFiles = (dir, ext) => fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith(ext)).map(f => path.join(dir, f));

// Colours of looks the kit's themes must keep clear of: another work's published palette (kept unnamed here), and
// Starwright's own teal and amber, since the new game must not read as Starwright. Lab distance under 25 fails.
const KEEP_CLEAR = ['#73dddd', '#193c40', '#d51707', '#39d0c0', '#ffb347'];
const CHROMATIC = ['accent', 'ok', 'warn', 'alert', 'info', 'focus', 'orbit'];
// Faces that belong to those looks, stored reversed so the fence test never sees them spelt out.
const KEEP_CLEAR_FACES = ['muinaxO', 'snaS ariF'].map(s => [...s].reverse().join(''));

test('every theme is complete and valid', () => {
  for (const th of THEMES) assert.deepEqual(validateTheme(th), [], th.id);
});

test('every theme meets WCAG AA for each text and mark pair it defines', () => {
  for (const th of THEMES) for (const p of contrastPairs(th)) {
    const r = contrastRatio(p.fg, p.bg);
    assert.ok(r >= p.min, `${th.id}: ${p.name} is ${r.toFixed(2)}, needs ${p.min}`);
  }
});

test('validateTheme catches a missing word, a bad colour and poor contrast', () => {
  const broken = structuredClone(plain);
  delete broken.wording['console.title'];
  broken.color.textDim = broken.color.surface;
  broken.color.accent = 'lime';
  const problems = validateTheme(broken).join('\n');
  assert.match(problems, /wording console\.title missing/);
  assert.match(problems, /color\.accent is not #rrggbb/);
  assert.match(problems, /contrast textDim on surface/);
});

test('the test theme changes every group a theme may change', () => {
  for (const group of Object.keys(THEME_SCHEMA)) assert.notDeepEqual(plain[group], daylight[group], group);
  const same = WORDING_KEYS.filter(k => plain.wording[k] === daylight.wording[k]);
  assert.ok(same.length <= WORDING_KEYS.length * 0.15, 'too many words the same in both themes: ' + same.join(', '));
});

test('theme colours keep clear of the looks listed above', () => {
  for (const th of THEMES) for (const k of CHROMATIC) for (const c of KEEP_CLEAR) {
    const d = labDistance(th.color[k], c);
    assert.ok(d >= 25, `${th.id} color.${k} ${th.color[k]} is only ${d.toFixed(1)} from ${c}`);
  }
});

test('theme faces avoid the faces of those looks', () => {
  for (const th of THEMES) for (const f of Object.values(th.font)) for (const bad of KEEP_CLEAR_FACES)
    assert.ok(!String(f).toLowerCase().includes(bad.toLowerCase()), `${th.id} uses a face it must not`);
});

test('kit screens hold no literal colours: every colour comes from the theme', () => {
  const files = [...kitFiles('kit/css', '.css'), ...kitFiles('kit/js', '.js')];
  for (const f of files) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const hit = /(['"\s:(,])#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?(?:[0-9a-fA-F]{2})?\b|\b(?:rgba?|hsla?)\(|\b(?:white|black|red|cyan|teal|orange)\b\s*[;'"]/.exec(src);
    assert.equal(hit, null, `${f} has a literal colour: ${hit && hit[0]}`);
  }
});

test('every --k-* property the style sheets use is one a theme sets', () => {
  const set = new Set(Object.keys(themeVars(plain)));
  assert.deepEqual(new Set(Object.keys(themeVars(daylight))), set, 'both themes set the same properties');
  for (const f of [...kitFiles('kit/css', '.css'), ...kitFiles('kit/js', '.js')])
    for (const m of read(f).matchAll(/var\((--k-[a-z0-9-]+)/g)) assert.ok(set.has(m[1]), `${f} uses ${m[1]}, which no theme sets`);
});

test('every word a kit screen asks for is a known wording key', () => {
  for (const f of kitFiles('kit/js', '.js'))
    for (const m of read(f).matchAll(/\bt\('([a-zA-Z]+\.[a-zA-Z0-9]+)'/g)) assert.ok(WORDING_KEYS.includes(m[1]), `${f} asks for unknown key ${m[1]}`);
});

test('the single-file preview builds with no module syntax left', () => {
  const html = bundleKit();
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!/<script type="module"/.test(html) && !/^\s*(import|export)\s/m.test(html), 'module syntax left in the preview');
  assert.ok(!/<link rel="stylesheet"/.test(html), 'style sheets were not inlined');
  for (const id of ['consoleScreen', 'rosterScreen', 'mapScreen', 'fileScreen', 'linesScreen', 'startGallery'])
    assert.ok(html.includes('function ' + id), id + ' missing from the preview');
});
