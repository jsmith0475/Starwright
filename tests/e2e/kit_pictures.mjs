// End-to-end pictures of the screen kit (kit/index.html): every screen under every registered theme at 1280x800,
// compared with a stored baseline for this platform. Used by tests/e2e/kit.mjs; run on its own it checks only the
// pictures (handy for refreshing baselines).
//   node tests/e2e/kit_pictures.mjs                      compare (writes a baseline when this platform has none)
//   KIT_UPDATE_BASELINES=1 node tests/e2e/kit_pictures.mjs   rewrite this platform's baselines
// Baselines: tests/e2e/kit_baselines/<platform>-dpr<N>/<screen>-<theme>.png (cloud and Mac never compare).
// Current pictures and diff images: tests/out/kit/.
// A picture fails when more than 0.5% of its pixels differ by more than 24 in any channel. PNGs are decoded in
// the browser (two images drawn into canvases), so the suite needs no image library.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const KIT_ROOT = path.resolve(HERE, '../..');
export const KIT_OUT = path.join(KIT_ROOT, 'tests/out/kit');
export const KIT_SIZE = { width: 1280, height: 800 };
export const KIT_DIFF_LEVEL = 24;       // a pixel differs when some channel moves by more than this
export const KIT_DIFF_SHARE = 0.005;    // a picture fails when more than this share of pixels differ

// KIT_CHANNEL=chrome uses the installed Chrome (as on Jerry's Mac); KIT_DSF=2 takes retina pictures.
export const KIT_DSF = Number(process.env.KIT_DSF) || 1;
export function kitPlatformKey(dsf) { return `${process.platform}-dpr${dsf}`; }

/** Open one gallery screen under one theme, still, and wait until it has drawn. */
export async function kitOpen(page, baseUrl, screen, theme, extra = '') {
  await page.goto(`${baseUrl}kit/index.html?screen=${screen}&theme=${theme}&still=1${extra}`);
  await page.waitForFunction(s => window.__kit && window.__kit.current && document.querySelector(`[data-screen="${s}"]`), screen);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  if (screen === 'console') await page.evaluate(() => window.__kit.current.step(150));
  await kitSettle(page);
}

/** Wait two frames and for every running CSS transition or animation to end (theme colours fade in on load). */
export async function kitSettle(page) {
  await page.evaluate(async () => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.all(document.getAnimations().map(a => a.finished.catch(() => null)));
    await new Promise(r => requestAnimationFrame(r));
  });
}

/** The screens and themes the gallery offers, read from its own bar. */
export function kitListed(page) {
  return page.evaluate(() => ({
    screens: [...document.querySelectorAll('[data-action="gallery-screen"]')].map(b => b.dataset.id),
    themes: [...document.querySelectorAll('[data-action="gallery-theme"]')].map(b => b.dataset.id),
  }));
}

/** Compare two PNG buffers in the page. -> { w, h, differ, share, sizeMatch, diffPng (Buffer|null) } */
export async function kitCompare(page, pngA, pngB) {
  const r = await page.evaluate(async ([a, b, level]) => {
    const load = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + src; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMatch: false, w: ia.width, h: ia.height, w2: ib.width, h2: ib.height };
    const w = ia.width, h = ia.height;
    const px = img => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
    const da = px(ia), db = px(ib);
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ox = out.getContext('2d'); const od = ox.createImageData(w, h);
    let differ = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
      if (d > level) { differ++; od.data[i] = 255; od.data[i + 1] = 0; od.data[i + 2] = 0; od.data[i + 3] = 255; }
      else { const g = (da[i] + da[i + 1] + da[i + 2]) / 3 * 0.3; od.data[i] = od.data[i + 1] = od.data[i + 2] = g; od.data[i + 3] = 255; }
    }
    ox.putImageData(od, 0, 0);
    return { sizeMatch: true, w, h, differ, diff: differ ? out.toDataURL('image/png').split(',')[1] : null };
  }, [pngA.toString('base64'), pngB.toString('base64'), KIT_DIFF_LEVEL]);
  return { ...r, share: r.sizeMatch ? r.differ / (r.w * r.h) : 1, diffPng: r.diff ? Buffer.from(r.diff, 'base64') : null };
}

/**
 * Picture every screen x theme and compare with this platform's baselines.
 *   ok(cond, what)  the suite's check counter;  note(what)  a remark that is neither pass nor fail
 */
export async function kitPictures(page, baseUrl, { ok, note, dsf = KIT_DSF, update = process.env.KIT_UPDATE_BASELINES === '1' }) {
  fs.mkdirSync(KIT_OUT, { recursive: true });
  const dir = path.join(HERE, 'kit_baselines', kitPlatformKey(dsf));
  fs.mkdirSync(dir, { recursive: true });
  await kitOpen(page, baseUrl, 'console', 'plain');
  const { screens, themes } = await kitListed(page);
  ok(screens.length >= 5 && themes.length >= 2, `gallery lists ${screens.length} screens (${screens.join(', ')}) and ${themes.length} themes (${themes.join(', ')})`);
  for (const screen of screens) {
    for (const theme of themes) {
      await kitOpen(page, baseUrl, screen, theme);
      await page.mouse.move(KIT_SIZE.width - 2, KIT_SIZE.height - 2);
      const shot = await page.screenshot();
      const name = `${screen}-${theme}.png`;
      fs.writeFileSync(path.join(KIT_OUT, name), shot);
      const base = path.join(dir, name);
      if (update || !fs.existsSync(base)) {
        fs.writeFileSync(base, shot);
        note(`baseline ${update ? 'rewritten' : 'created'}: ${path.relative(KIT_ROOT, base)}`);
        continue;
      }
      const c = await kitCompare(page, fs.readFileSync(base), shot);
      const diffName = `${screen}-${theme}-diff.png`;
      if (c.diffPng) fs.writeFileSync(path.join(KIT_OUT, diffName), c.diffPng);
      else if (fs.existsSync(path.join(KIT_OUT, diffName))) fs.rmSync(path.join(KIT_OUT, diffName));
      ok(c.sizeMatch && c.share <= KIT_DIFF_SHARE,
        `picture ${screen} / ${theme} matches the ${kitPlatformKey(dsf)} baseline` +
        (c.sizeMatch ? ` (${c.differ} of ${c.w * c.h} pixels differ, ${(c.share * 100).toFixed(3)}%)` : ` (size ${c.w}x${c.h} vs ${c.w2}x${c.h2})`) +
        (c.diffPng && c.share > KIT_DIFF_SHARE ? `, see tests/out/kit/${diffName}` : ''));
    }
  }
  return { screens, themes };
}

// ---- run on its own: pictures only
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { startServer, loadPlaywright, CHROMIUM_ARGS } = await import('./server.mjs');
  const { chromium } = await loadPlaywright();
  const problems = [], notes = [];
  let checks = 0;
  const ok = (cond, what) => { checks++; if (!cond) { problems.push('FAILED: ' + what); console.log('  ✗ ' + what); } else console.log('  ✓ ' + what); return !!cond; };
  const note = what => { notes.push(what); console.log('  · ' + what); };
  const server = await startServer(KIT_ROOT);
  const browser = await chromium.launch(process.env.KIT_CHANNEL ? { channel: process.env.KIT_CHANNEL } : { args: CHROMIUM_ARGS });
  try {
    const ctx = await browser.newContext({ viewport: KIT_SIZE, deviceScaleFactor: KIT_DSF });
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error' && !/^\[\.WebGL/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', e => problems.push('page error: ' + (e.stack || e.message)));
    await kitPictures(page, server.url, { ok, note });
    await ctx.close();
  } catch (err) { problems.push('threw: ' + (err.stack || err.message)); }
  await browser.close(); await server.close();
  console.log(`\n${checks} checks, ${problems.length} problem(s), ${notes.length} note(s)`);
  for (const p of problems) console.log('  ' + p);
  process.exit(problems.length ? 1 : 0);
}
