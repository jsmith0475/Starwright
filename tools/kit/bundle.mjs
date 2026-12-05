// Packs the screen kit's gallery (kit/index.html, its modules and its style sheets) into one self-contained HTML file
// that opens straight from disk (file://) in Chrome, with no server: ES modules do not load from file://, so the
// modules are concatenated in dependency order inside one function, imports dropped and exports made plain.
//   node tools/kit/bundle.mjs [out.html]      default tests/out/kit-preview.html
// The kit's own rule makes this safe: named exports only, relative imports between kit files only, and no two
// modules declare the same top-level name (checked here; the build stops if they do).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KIT = path.join(ROOT, 'kit');
const IMPORT = /^import\s+(?:\{([^}]*)\}|(\w+))\s+from\s+'(\.[^']+)';\s*$/;

export function bundleKit() {
  const order = [], seen = new Set(), defaults = new Map();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const line of src.split('\n')) {
      if (!line.startsWith('import ')) continue;
      const m = IMPORT.exec(line);
      if (!m) throw new Error(`${path.relative(ROOT, file)}: import the bundler cannot read: ${line}`);
      const dep = path.resolve(path.dirname(file), m[3]);
      if (!dep.startsWith(KIT + path.sep)) throw new Error(`${path.relative(ROOT, file)} imports outside kit/: ${m[3]}`);
      if (m[2]) defaults.set(dep, m[2]);
      visit(dep);
    }
    order.push(file);
  }
  visit(path.join(KIT, 'js/gallery.js'));

  const names = new Map();
  const parts = order.map(file => {
    const rel = path.relative(ROOT, file);
    let src = fs.readFileSync(file, 'utf8').split('\n').filter(l => !l.startsWith('import ')).join('\n');
    if (/^export default /m.test(src)) {
      const name = defaults.get(file);
      if (!name) throw new Error(`${rel}: default export with no importer`);
      src = src.replace(/^export default /m, `const ${name} = `);
    }
    src = src.replace(/^export (?=(?:async )?function|const|let|class)/gm, '');
    if (/^export /m.test(src)) throw new Error(`${rel}: export form the bundler cannot read`);
    for (const m of src.matchAll(/^(?:async )?(?:function\*?|const|let|class)\s+(\w+)/gm)) {
      if (names.has(m[1])) throw new Error(`top-level name ${m[1]} is declared in both ${names.get(m[1])} and ${rel}`);
      names.set(m[1], rel);
    }
    return `// ---- ${rel}\n${src}`;
  });

  const html = fs.readFileSync(path.join(KIT, 'index.html'), 'utf8');
  const css = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
    .map(m => `/* ${m[1]} */\n` + fs.readFileSync(path.join(KIT, m[1]), 'utf8')).join('\n');
  const body = `(function () {\n'use strict';\n${parts.join('\n')}\nstartGallery(document.getElementById('kit'));\n})();`;
  return html
    .replace(/(<link rel="stylesheet"[^>]*>\n?)+/, () => `<style>\n${css}\n</style>\n`)
    .replace(/<script type="module">[\s\S]*?<\/script>/, () => `<script>\n${body.replace(/<\/script/gi, '<\\/script')}\n</script>`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || path.join(ROOT, 'tests/out/kit-preview.html'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, bundleKit());
  console.log('wrote ' + path.relative(process.cwd(), out));
}
