// Content fence: fails if a protected third-party term appears in any text file
// of the repository (tracked, or untracked and not ignored). Only SHA-256 hashes
// of the terms are stored (tests/fence/terms.json); the terms themselves must
// never be written into the repo. Matching is case-sensitive and whole-word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF_TERMS = 'tests/fence/terms.json';
const SKIP_EXT = new Set('png jpg jpeg gif webp mp4 mov webm glb gltf bin wasm ico woff woff2 ttf otf pdf zip gz mp3 wav ogg'.split(' '));
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_WORDS = 3;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const HASHES = new Set(JSON.parse(readFileSync(join(ROOT, SELF_TERMS), 'utf8')).terms.map((t) => t.hash));

// Words: letters/digits with inner hyphens and dots kept together.
const TOKEN = /[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)*/gu;

// Returns [{ text, index }] for every protected term found in a string.
function findHits(text) {
  const hits = [];
  for (const m of text.matchAll(TOKEN)) {
    // The token itself, plus its hyphen/dot-separated parts as separate words.
    const parts = m[0].split(/[-.]/);
    const seqs = parts.length > 1 ? [[m[0]], parts] : [[m[0]]];
    for (const words of seqs) {
      for (const w of words) if (HASHES.has(sha(w))) hits.push({ text: w, index: m.index });
    }
  }
  // Multi-word windows over whole tokens, only when separated by plain whitespace.
  const toks = [...text.matchAll(TOKEN)];
  for (let i = 0; i < toks.length; i++) {
    let phrase = toks[i][0];
    for (let n = 2; n <= MAX_WORDS && i + n <= toks.length; n++) {
      const prev = toks[i + n - 2], cur = toks[i + n - 1];
      const gap = text.slice(prev.index + prev[0].length, cur.index);
      if (!/^\s+$/.test(gap)) break;
      phrase += ' ' + cur[0];
      if (HASHES.has(sha(phrase))) hits.push({ text: phrase, index: toks[i].index });
    }
    // Windows made of sub-parts (e.g. "x-y z"): try parts of the first token too.
    const parts = toks[i][0].split(/[-.]/);
    if (parts.length > 1) {
      let phrase2 = parts[parts.length - 1];
      for (let n = 2; n <= MAX_WORDS && i + n <= toks.length; n++) {
        const prev = toks[i + n - 2], cur = toks[i + n - 1];
        const gap = text.slice(prev.index + prev[0].length, cur.index);
        if (!/^\s+$/.test(gap)) break;
        phrase2 += ' ' + cur[0];
        if (HASHES.has(sha(phrase2))) hits.push({ text: phrase2, index: toks[i].index });
      }
    }
  }
  return hits;
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\n').filter(Boolean);
}

function listFiles() {
  const set = new Set([...git('ls-files'), ...git('ls-files', '--others', '--exclude-standard')]);
  return [...set].filter((f) => {
    if (f === SELF_TERMS) return false;
    const dot = f.lastIndexOf('.');
    const ext = dot > f.lastIndexOf('/') ? f.slice(dot + 1).toLowerCase() : '';
    return !SKIP_EXT.has(ext);
  }).sort();
}

test('repository contains no protected third-party terms', () => {
  const problems = [];
  for (const f of listFiles()) {
    let st;
    try { st = statSync(join(ROOT, f)); } catch { continue; } // deleted or unreadable
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    const text = readFileSync(join(ROOT, f), 'utf8');
    if (text.includes('\u0000')) continue; // binary
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const h of findHits(lines[i])) problems.push(`${f}:${i + 1}: a protected term: "${h.text}"`);
    }
  }
  assert.equal(problems.length, 0, `Protected third-party content found (remove it):\n${problems.join('\n')}`);
});

// Self-test: terms are assembled at runtime so they never appear in this source.
const rev = (s) => [...s].reverse().join('');
const codes = (...c) => String.fromCharCode(...c);

test('fence self-test', () => {
  const orc = codes(79, 82, 67); // upper-case three-letter acronym
  assert.ok(HASHES.has(sha(orc)), 'hash set has the constructed term');
  assert.ok(findHits(`the ${orc} fleet`).length > 0);
  assert.equal(findHits(`${orc.toLowerCase()} and ${orc[0]}${orc.slice(1).toLowerCase()}s`).length, 0);
  assert.equal(findHits(`${orc}S gathered`).length, 0);

  const two = rev('onU xE'); // two-word term
  assert.ok(findHits(`A sentence with ${two} in the middle.`).length > 0);
  assert.equal(findHits(`A sentence with ${two}x in the middle.`).length, 0);

  const hyph = rev('onU-xE');
  assert.ok(findHits(`see ${hyph}.`).length > 0);
  const dom = rev('moc.onu-xe');
  assert.ok(findHits(`visit https://${dom}/page`).length > 0);

  const gem = rev('MEG'), fal = rev('LAF');
  assert.ok(findHits(`a ${gem} drive`).length > 0);
  assert.equal(findHits(`${gem}S and ${fal}L`).length, 0);
  assert.equal(findHits('gem apex orc Hill sphere McGraw-Hill').length, 0);
});
