// Reads protected terms from stdin (one per line, case kept) and prints a JSON
// array of { words, hash } sorted by hash, where hash is the SHA-256 (hex) of
// the exact term text.
//
// The terms come from the project's private notes. NEVER commit the plain list:
// this repository is public and MIT-licensed, and the terms belong to someone else.
// Usage: pbpaste | node tools/fence/hash_terms.mjs > /tmp/terms-out.json
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const lines = readFileSync(0, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const seen = new Set();
const out = [];
for (const term of lines) {
  const hash = createHash('sha256').update(term).digest('hex');
  if (seen.has(hash)) continue;
  seen.add(hash);
  out.push({ words: term.split(/\s+/).length, hash });
}
out.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
