// End-to-end test of the screen kit gallery (kit/index.html), for every screen under every theme the page lists:
//   1. pictures at 1280x800 against this platform's baselines (see kit_pictures.mjs)
//   2. swapping the theme live keeps the controls, their Tab order, the data-action set, the screen's state and
//      what a fixed input script does; only the words change (and they must change)
//   3. WCAG AA contrast of every visible piece of text against its nearest opaque background (disabled buttons
//      are exempt, as WCAG exempts inactive controls); the worst pair per theme is printed
//   4. Mac keyboard and Logitech MX mouse: Tab reaches every control, Enter and Space press every button like a
//      click, Cmd (Meta) chords are ignored, console keys (Space, 1-4, ?), mouse buttons 3/4, the horizontal
//      thumb wheel, vertical wheel zoom and drag on the map; no page errors, console errors or missing wording
//   5. Retina: the map canvas backing store is twice its CSS size at deviceScaleFactor 2 and follows a resize
//   node tests/e2e/kit.mjs            KIT_UPDATE_BASELINES=1 rewrites the picture baselines
// Output: tests/out/kit/*.png (current pictures and any diff images).
import { startServer, loadPlaywright, CHROMIUM_ARGS } from './server.mjs';
import { kitPictures, kitOpen, kitSettle, KIT_ROOT, KIT_SIZE, KIT_DSF } from './kit_pictures.mjs';

const { chromium } = await loadPlaywright();
const t0 = Date.now();
const problems = [], notes = [];
let checks = 0;
function ok(cond, what) { checks++; if (!cond) { problems.push('FAILED: ' + what); console.log('  ✗ ' + what); } else console.log('  ✓ ' + what); return !!cond; }
function note(what) { notes.push(what); console.log('  · ' + what); }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- helpers that run inside the page (installed before the gallery's own scripts)
function pageHelpers() {
  const H = {};
  const root = () => document.querySelector('[data-screen]');
  H.desc = n => {
    if (!n || n === document.body) return 'body';
    const d = n.dataset || {};
    return [n.tagName.toLowerCase(), d.action || '', n.getAttribute('role') || '', d.id || d.ref || '', d.region || (n.closest('[data-region]') ? n.closest('[data-region]').dataset.region : '')].join('|');
  };
  H.visible = n => {
    if (!n.getClientRects().length) return false;
    for (let a = n; a && a.nodeType === 1; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  // Tab walk: start from a sentinel at the very start of the screen root
  H.walkStart = () => {
    const s = document.createElement('span'); s.tabIndex = -1; s.id = '__kit_sentinel';
    root().prepend(s); s.focus(); H.seen = new Set();
  };
  H.walkStep = () => {
    const a = document.activeElement, r = root();
    if (!a || !r.contains(a) || a.id === '__kit_sentinel') return null;
    H.seen.add(a); return H.desc(a);
  };
  H.walkEnd = () => {
    const s = document.getElementById('__kit_sentinel'); if (s) s.remove();
    const r = root();
    const focusable = [...r.querySelectorAll('button, [tabindex], a[href], input, select, textarea')]
      .filter(n => !n.disabled && n.tabIndex >= 0 && H.visible(n));
    const missed = focusable.filter(n => !H.seen.has(n)).map(H.desc);
    // every data-action control must be reachable: itself in the walk, an option of a reachable listbox, or disabled
    const orphan = [...r.querySelectorAll('[data-action]')].filter(n => H.visible(n) && !n.disabled && !H.seen.has(n) &&
      !(n.getAttribute('role') === 'option' && H.seen.has(n.closest('[role="listbox"]')))).map(H.desc);
    return { missed, orphan };
  };
  H.actions = () => [...root().querySelectorAll('[data-action]')].map(n => n.dataset.action).sort();
  H.text = () => root().innerText.replace(/\s+/g, ' ').trim();
  // state: everything a control can change, minus the words
  H.state = () => {
    const r = document.querySelector('.k-root');
    const attrs = [...r.querySelectorAll('[aria-selected="true"], [aria-pressed], [aria-expanded], [hidden], button, canvas, [aria-activedescendant]')]
      .filter(n => n.dataset.action !== 'gallery-theme').map(n =>
      [H.desc(n), n.getAttribute('aria-selected'), n.getAttribute('aria-pressed'), n.getAttribute('aria-expanded'), n.hidden, n.disabled,
        n.getAttribute('aria-activedescendant'), n.dataset.lat, n.dataset.lon, n.dataset.zoom, n.dataset.selected].join(','));
    const cur = window.__kit.current;
    const st = cur && typeof cur.state === 'function' ? cur.state() : null;
    const file = document.querySelector('.k-file');
    const vals = [...r.querySelectorAll('.k-value:not(.k-file-count)')].map(n => n.textContent).join('|');   // numbers, ids, times: data, not wording (the page count is worded)
    return JSON.stringify({ screen: window.__kit.screen(), st, attrs, page: file && file.kitFile ? file.kitFile.page() : null, vals });
  };
  H.sig = () => H.state() + '|' + H.text() + '|' + window.__kit.theme();

  // contrast
  const parse = s => { const m = /rgba?\(([^)]+)\)/.exec(s); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const over = (top, bot) => { const a = top[3]; return [top[0] * a + bot[0] * (1 - a), top[1] * a + bot[1] * (1 - a), top[2] * a + bot[2] * (1 - a), 1]; };
  const lum = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = c => '#' + c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  function backdrop(n) {
    const layers = [];
    for (let a = n; a && a.nodeType === 1; a = a.parentElement) {
      const c = parse(getComputedStyle(a).backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = [255, 255, 255, 1];   // the canvas of the page if nothing is opaque
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  }
  function svgBackdrop(n) {
    // svg text drawn on a filled shape earlier in the same svg (the person badge)
    const svgEl = n.ownerSVGElement;
    if (!svgEl) return null;
    let found = null;
    for (const s of svgEl.querySelectorAll('circle, rect, polygon, path, ellipse')) {
      if (s.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) {
        const f = parse(getComputedStyle(s).fill); if (f && f[3] > 0) found = f;
      }
    }
    return found;
  }
  H.contrast = () => {
    const out = { checked: 0, exempt: 0, fails: [], worst: null };
    const all = [...document.querySelector('.k-root').querySelectorAll('*')];
    for (const n of all) {
      const direct = [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim());
      if (!direct || !H.visible(n)) continue;
      if (n.closest('button:disabled')) { out.exempt++; continue; }
      const cs = getComputedStyle(n);
      const isSvg = n instanceof SVGElement;
      let fg = parse(isSvg ? cs.fill : cs.color);
      if (!fg) continue;
      let op = 1; for (let a = n; a && a.nodeType === 1; a = a.parentElement) op *= Number(getComputedStyle(a).opacity);
      fg = [fg[0], fg[1], fg[2], fg[3] * op];
      let bg = isSvg ? svgBackdrop(n) : null;
      bg = bg ? over(bg, backdrop(n.ownerSVGElement)) : backdrop(n);
      const fgc = over(fg, bg);
      const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
      const min = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const r = ratio(fgc, bg);
      out.checked++;
      const item = { what: H.desc(n) + ' "' + n.textContent.trim().slice(0, 24) + '"', fg: hex(fgc), bg: hex(bg), ratio: +r.toFixed(2), min, size };
      if (!out.worst || r / min < out.worst.ratio / out.worst.min) out.worst = item;
      if (r < min) out.fails.push(item);
    }
    return out;
  };
  H.aux = (sel, button) => {
    const n = document.querySelector(sel); const r = n.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, button, buttons: 0, clientX: r.left + r.width / 2, clientY: r.top + Math.min(r.height / 2, 30) };
    n.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: button === 3 ? 8 : 16 }));
    n.dispatchEvent(new MouseEvent('mouseup', o));
    n.dispatchEvent(new MouseEvent('auxclick', o));
  };
  H.selId = sel => { const n = document.querySelector(sel + ' [aria-selected="true"]'); return n ? (n.dataset.id || n.dataset.ref) : null; };
  H.canvas = () => { const c = document.querySelector('[data-action="map-canvas"]'); return { lat: +c.dataset.lat, lon: +c.dataset.lon, zoom: +c.dataset.zoom, selected: c.dataset.selected }; };
  H.focusRegion = () => { const a = document.activeElement; const r = a && a.closest('[data-region]'); return r ? r.dataset.region : H.desc(a); };
  H.frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  window.__kt = H;
}

const server = await startServer(KIT_ROOT);
const browser = await chromium.launch(process.env.KIT_CHANNEL ? { channel: process.env.KIT_CHANNEL } : { args: CHROMIUM_ARGS });
let where = 'start';
const errors = [];
function watch(page) {
  page.on('console', m => {
    const s = m.text();
    if (/^\[\.WebGL/.test(s)) return;
    if (m.type() === 'error' || (m.type() === 'warning' && /^kit:/.test(s))) errors.push({ where, text: `console ${m.type()}: ${s}` });
  });
  page.on('pageerror', e => errors.push({ where, text: 'page error: ' + (e.stack || e.message) }));
}
const ev = (page, fn, arg) => page.evaluate(fn, arg);
const frames = page => kitSettle(page);

try {
  const ctx = await browser.newContext({ viewport: KIT_SIZE, deviceScaleFactor: KIT_DSF });
  await ctx.addInitScript(pageHelpers);
  const page = await ctx.newPage(); page.setDefaultTimeout(30000);
  watch(page);
  const open = async (screen, theme) => { where = `${screen}/${theme}`; await kitOpen(page, server.url, screen, theme); };

  // ---------------------------------------------------------------- 1. pictures
  console.log('\n=== 1. pictures ===');
  where = 'pictures';
  const { screens, themes } = await kitPictures(page, server.url, { ok, note });

  // ---------------------------------------------------------------- 2. theme swap
  console.log('\n=== 2. a live theme swap changes words only ===');
  async function tabWalk() {
    await ev(page, () => window.__kt.walkStart());
    const stops = [];
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      const d = await ev(page, () => window.__kt.walkStep());
      if (d == null) break;
      stops.push(d);
    }
    const end = await ev(page, () => window.__kt.walkEnd());
    return { stops, ...end };
  }
  async function inputScript(screen) {
    if (screen === 'console') {
      await ev(page, () => document.querySelector('[data-screen="console"]').focus());
      await page.keyboard.press('1');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
      await page.keyboard.press('End'); await page.keyboard.press('Space');
      return ev(page, () => window.__kit.current.state());
    }
    if (screen === 'roster') {
      await page.focus('.k-roster-list');
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      return ev(page, () => ({ sel: window.__kt.selId('.k-roster-list'), card: document.querySelector('.k-person').dataset.person }));
    }
    if (screen === 'map') {
      await page.focus('[data-action="map-canvas"]');
      for (const k of ['ArrowLeft', '=', ']']) await page.keyboard.press(k);
      return ev(page, () => window.__kt.canvas());
    }
    if (screen === 'file') {
      await page.focus('.k-file-list'); await page.keyboard.press('ArrowDown');
      await page.click('[data-action="file-next"]');
      return ev(page, () => ({ sel: window.__kt.selId('.k-file-list'), page: document.querySelector('.k-file').kitFile.page(), text: document.querySelector('.k-file-text').innerText }));
    }
    if (screen === 'lines') {
      await page.click('[data-action="lines-more"]'); await page.click('[data-action="lines-more"]');
      return ev(page, () => ({ status: document.querySelector('.k-lines .k-panel-head .k-value').textContent,
        more: document.querySelector('[data-action="lines-more"]').disabled, vals: [...document.querySelectorAll('.k-lines-grid .k-value')].map(n => n.textContent) }));
    }
    return null;
  }

  for (const screen of screens) {
    await open(screen, themes[0]);
    const walkA = await tabWalk();
    const actsA = await ev(page, () => window.__kt.actions());
    const textA = await ev(page, () => window.__kt.text());
    ok(walkA.stops.length > 0 && walkA.stops.length < 80, `${screen}: Tab walk under ${themes[0]} has ${walkA.stops.length} stops`);
    for (const th of themes.slice(1)) {
      await ev(page, id => window.__kit.setTheme(id), th); await frames(page);
      where = `${screen}/${th} (live)`;
      const walkB = await tabWalk();
      const actsB = await ev(page, () => window.__kt.actions());
      const textB = await ev(page, () => window.__kt.text());
      ok(same(walkA.stops, walkB.stops), `${screen}: same focus stops in the same order after swapping ${themes[0]} -> ${th}` +
        (same(walkA.stops, walkB.stops) ? '' : `\n      ${themes[0]}: ${walkA.stops.join(' ; ')}\n      ${th}: ${walkB.stops.join(' ; ')}`));
      ok(same(actsA, actsB), `${screen}: same data-action set (${new Set(actsA).size} kinds, ${actsA.length} in all) under ${th}`);
      ok(textA !== textB, `${screen}: visible words change under ${th} (wording comes from the theme)`);
    }
    // the same input under every theme lands in the same state; a live swap after it keeps that state
    const results = [];
    for (const th of themes) {
      await open(screen, th);
      results.push(await inputScript(screen));
    }
    ok(results.every(r => same(r, results[0])), `${screen}: the input script gives the same result under ${themes.join(', ')}: ${JSON.stringify(results[0]).slice(0, 140)}` +
      (results.every(r => same(r, results[0])) ? '' : '\n      ' + results.map(r => JSON.stringify(r).slice(0, 300)).join('\n      ')));
    const before = await ev(page, () => window.__kt.state());
    await ev(page, id => window.__kit.setTheme(id), themes[0]); await frames(page);
    const after = await ev(page, () => window.__kt.state());
    ok(before === after, `${screen}: swapping ${themes[themes.length - 1]} -> ${themes[0]} live keeps the screen's state (selection, page, view, pressed buttons)`);
    if (before !== after) console.log('      before ' + before.slice(0, 400) + '\n      after  ' + after.slice(0, 400));
  }

  // ---------------------------------------------------------------- 3. contrast
  console.log('\n=== 3. contrast (WCAG AA; disabled buttons exempt as inactive controls) ===');
  for (const th of themes) {
    let worst = null, exempt = 0, total = 0;
    for (const screen of screens) {
      await open(screen, th);
      const views = [['', null]];
      if (screen === 'console') views.push([' with the key list open', async () => { await ev(page, () => document.querySelector('[data-screen="console"]').focus()); await page.keyboard.press('?'); }]);
      if (screen === 'file') views.push([' with the record closed', () => page.click('[data-action="file-close"]')]);
      for (const [label, prep] of views) {
        if (prep) { await prep(); await frames(page); }
        const c = await ev(page, () => window.__kt.contrast());
        total += c.checked; exempt += c.exempt;
        if (c.worst && (!worst || c.worst.ratio / c.worst.min < worst.ratio / worst.min)) worst = { ...c.worst, screen };
        ok(c.fails.length === 0, `${th} / ${screen}${label}: ${c.checked} text items reach AA` + (c.fails.length ? ': ' + c.fails.slice(0, 6).map(f => `${f.what} ${f.fg} on ${f.bg} = ${f.ratio} < ${f.min}`).join('; ') : ''));
      }
    }
    console.log(`    ${th}: worst pair ${worst ? `${worst.screen} ${worst.what} ${worst.fg} on ${worst.bg} = ${worst.ratio} (needs ${worst.min})` : 'none'}; ${total} checked, ${exempt} disabled-button labels exempt`);
    note(`${th}: worst contrast ${worst ? `${worst.ratio} (needs ${worst.min}) ${worst.fg} on ${worst.bg}, ${worst.screen} ${worst.what}` : 'n/a'}; ${exempt} disabled-button labels exempt`);
  }

  // ---------------------------------------------------------------- 4. keyboard and mouse
  console.log('\n=== 4. keyboard (Mac) and mouse (MX) ===');
  const PREP = {   // make a button enabled and able to change something before pressing it
    'dep-prev': () => page.click('[data-action="dep-next"]'),
    'person-prev': () => page.click('[data-action="person-next"]'),
    'file-prev': () => page.click('[data-action="file-next"]'),
    'map-reset': async () => { await page.focus('[data-action="map-canvas"]'); await page.keyboard.press('ArrowLeft'); },
  };
  for (const th of themes) {
    for (const screen of screens) {
      await open(screen, th);
      const walk = await tabWalk();
      ok(walk.missed.length === 0 && walk.orphan.length === 0, `${th} / ${screen}: Tab reaches every control (${walk.stops.length} stops)` +
        (walk.missed.length ? '; missed: ' + walk.missed.join(', ') : '') + (walk.orphan.length ? '; no keyboard route to: ' + walk.orphan.join(', ') : ''));
      const ownButtons = await ev(page, () => [...document.querySelectorAll('[data-screen] button[data-action]')].map(b => b.dataset.action));
      const buttons = [...new Set(ownButtons)].map(a => ({ action: a, sel: `[data-screen] button[data-action="${a}"]` }));
      if (screen === screens[0]) {   // the gallery's own bar, once per theme
        buttons.push({ action: 'gallery-screen', sel: `[data-action="gallery-screen"][data-id="${screens[1]}"]` });
        const other = themes.find(x => x !== th);
        buttons.push({ action: 'gallery-theme', sel: `[data-action="gallery-theme"][data-id="${other}"]` });
      }
      for (const b of buttons) {
        const sigs = [];
        let base = null, disabled = false;
        for (const how of ['click', 'Enter', 'Space']) {
          await open(screen, th);
          if (PREP[b.action]) await PREP[b.action]();
          base = await ev(page, () => window.__kt.sig());
          if (await page.locator(b.sel).first().isDisabled()) { disabled = true; break; }
          if (how === 'click') await page.click(b.sel);
          else { await page.focus(b.sel); await page.keyboard.press(how); }
          await frames(page);
          sigs.push(await ev(page, () => window.__kt.sig()));
        }
        if (disabled) { ok(false, `${th} / ${screen}: ${b.action} is disabled even after its set-up step`); continue; }
        ok(sigs[0] !== base && sigs[1] === sigs[0] && sigs[2] === sigs[0], `${th} / ${screen}: ${b.action} does something, and Enter and Space do the same as a click` +
          (sigs[0] === base ? ' (click changed nothing)' : '') + (sigs[1] !== sigs[0] ? ' (Enter differs)' : '') + (sigs[2] !== sigs[0] ? ' (Space differs)' : ''));
      }

      // per-screen keys, Cmd chords, mouse buttons 3/4, wheels and drag
      await open(screen, th);
      // aim inside the part of the element that is actually visible: a list taller than its scrolling panel
      // (Daylight's roomier rows) can be scrolled so that its own box starts above the panel
      const box = sel => ev(page, s0 => {
        const n = document.querySelector(s0); let r = n.getBoundingClientRect();
        let top = r.top, bottom = r.bottom, left = r.left, right = r.right;
        for (let p = n.parentElement; p; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (/(auto|scroll|hidden)/.test(cs.overflow + cs.overflowY)) { const q = p.getBoundingClientRect(); top = Math.max(top, q.top); bottom = Math.min(bottom, q.bottom); left = Math.max(left, q.left); right = Math.min(right, q.right); }
        }
        return { x: (left + right) / 2, y: top + Math.min((bottom - top) / 2, 60) };
      }, sel);
      const hwheel = async (sel, dxs) => { const p = await box(sel); await page.mouse.move(p.x, p.y); for (const dx of dxs) { await page.mouse.wheel(dx, 0); await page.waitForTimeout(300); } };
      if (screen === 'console') {
        const sel = () => ev(page, () => window.__kit.current.state().selected);
        await ev(page, () => window.__kit.current.select('dep-5'));
        await page.focus('.k-dep-list');
        await page.keyboard.press('Meta+ArrowDown');
        ok(await sel() === 'dep-5', `${th} / console: Cmd+Down on the departures does not move the selection`);
        await page.keyboard.press('Meta+2');
        ok(await ev(page, () => window.__kt.focusRegion()) === 'schedule', `${th} / console: Cmd+2 does not move focus`);
        await page.keyboard.press('ArrowDown');
        ok(await sel() === 'dep-6', `${th} / console: Down still steps the departures`);
        const held0 = (await ev(page, () => window.__kit.current.state())).held;
        await page.keyboard.press('Space');
        const held1 = (await ev(page, () => window.__kit.current.state())).held;
        await page.keyboard.press('Space');
        const held2 = (await ev(page, () => window.__kit.current.state())).held;
        ok(held1 === !held0 && held2 === held0, `${th} / console: Space toggles hold (${held0} -> ${held1} -> ${held2})`);
        const regions = [];
        for (const k of ['1', '2', '3', '4']) { await page.keyboard.press(k); regions.push(await ev(page, () => window.__kt.focusRegion())); }
        ok(regions.join() === 'schedule,map,detail,log', `${th} / console: keys 1-4 focus the four regions: ${regions.join(', ')}`);
        await page.keyboard.press('?');
        const helpOn = await ev(page, () => ({ st: window.__kit.current.state().help, vis: window.__kt.visible(document.querySelector('.k-console-help')) }));
        await page.keyboard.press('?');
        const helpOff = await ev(page, () => ({ st: window.__kit.current.state().help, vis: window.__kt.visible(document.querySelector('.k-console-help')) }));
        ok(helpOn.st && helpOn.vis && !helpOff.st && !helpOff.vis, `${th} / console: ? shows and hides the key list`);
        await page.keyboard.press('?'); await page.keyboard.press('Escape');
        ok(!(await ev(page, () => window.__kit.current.state().help)), `${th} / console: Escape closes the key list`);
        // straight after load focus is on <body>: the console's keys must still work there
        await ev(page, () => { document.activeElement && document.activeElement.blur(); });
        const fromBody = { focus: await ev(page, () => document.activeElement === document.body) };
        await page.keyboard.press('?'); fromBody.help = (await ev(page, () => window.__kit.current.state().help));
        await page.keyboard.press('Escape');
        await ev(page, () => { document.activeElement && document.activeElement.blur(); });
        await page.keyboard.press('1'); fromBody.region = await ev(page, () => window.__kt.focusRegion());
        ok(fromBody.focus && fromBody.help && fromBody.region === 'schedule', `${th} / console: ? and 1 work with focus on the page body (${JSON.stringify(fromBody)})`);
        await ev(page, () => window.__kit.current.select('dep-5'));
        for (const [region, s] of [['departures', '.k-dep-list'], ['details', '.k-console-detail-body']]) {
          await ev(page, s0 => window.__kt.aux(s0, 3), s); const a = await sel();
          await ev(page, s0 => window.__kt.aux(s0, 4), s); await ev(page, s0 => window.__kt.aux(s0, 4), s); const b = await sel();
          ok(a === 'dep-4' && b === 'dep-6', `${th} / console: mouse buttons 3/4 over the ${region} step back and forward one (${a}, ${b})`);
          await ev(page, () => window.__kit.current.select('dep-5'));
        }
        await hwheel('.k-dep-list', [40, 40, 40]);
        const w1 = await sel();
        await hwheel('.k-dep-list', [-40]);
        const w2 = await sel();
        ok(w1 === 'dep-8' && w2 === 'dep-7', `${th} / console: the thumb wheel steps one departure per 40px notch (${w1}, ${w2})`);
        await hwheel('.k-dep-list', [120]);
        ok(await sel() === 'dep-8', `${th} / console: one large thumb-wheel notch is still one step`);
        await hwheel('.k-dep-list', [-12, -12]);
        ok(await sel() === 'dep-6', `${th} / console: small notches (as a retina screen reports them) still step one each`);
        await ev(page, () => window.__kit.current.select('dep-8'));
        const p = await box('.k-dep-list'); await page.mouse.move(p.x, p.y); await page.mouse.wheel(0, 120); await page.waitForTimeout(100);
        ok(await sel() === 'dep-8', `${th} / console: the vertical wheel over the departures does not change the selection`);
      }
      if (screen === 'roster') {
        const sel = () => ev(page, () => window.__kt.selId('.k-roster-list'));
        await page.focus('.k-roster-list');
        await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
        const s2 = await sel();
        await page.keyboard.press('Meta+ArrowDown');
        ok(await sel() === s2, `${th} / roster: Cmd+Down does not move the selection`);
        const ids = await ev(page, () => [...document.querySelectorAll('.k-roster-row')].map(r => r.dataset.id));
        ok(s2 === ids[2], `${th} / roster: Down twice selects the third person`);
        await ev(page, () => window.__kt.aux('.k-roster-list', 3)); const a = await sel();
        await ev(page, () => window.__kt.aux('.k-roster-list', 4)); await ev(page, () => window.__kt.aux('.k-roster-list', 4)); const b = await sel();
        ok(a === ids[1] && b === ids[3], `${th} / roster: mouse buttons 3/4 step back and forward one`);
        await ev(page, () => window.__kt.aux('.k-person', 3));
        ok(await sel() === ids[2], `${th} / roster: mouse button 3 over the card steps back too`);
        await hwheel('.k-roster-list', [40, 40, 40]); const w1 = await sel();
        await hwheel('.k-roster-list', [-40]); const w2 = await sel();
        ok(w1 === ids[5] && w2 === ids[4], `${th} / roster: the thumb wheel steps one person per 40px notch`);
        await hwheel('.k-roster-list', [200]);
        ok(await sel() === ids[5], `${th} / roster: one large thumb-wheel notch is still one step`);
      }
      if (screen === 'file') {
        const pg = () => ev(page, () => document.querySelector('.k-file').kitFile.page());
        await ev(page, () => window.__kt.aux('.k-file', 4)); const a = await pg();
        await ev(page, () => window.__kt.aux('.k-file', 3)); const b = await pg();
        ok(a === 1 && b === 0, `${th} / file: mouse buttons 4/3 step the record's pages (${a}, ${b})`);
        await page.focus('.k-file');
        await page.keyboard.press('Meta+ArrowRight');
        ok(await pg() === 0, `${th} / file: Cmd+Right does not turn the page`);
        await page.keyboard.press('ArrowRight');
        ok(await pg() === 1, `${th} / file: Right turns the page`);
        await page.focus('.k-file-list');
        await page.keyboard.press('Meta+ArrowDown');
        const s0 = await ev(page, () => window.__kt.selId('.k-file-list'));
        await page.keyboard.press('ArrowDown');
        const s1 = await ev(page, () => window.__kt.selId('.k-file-list'));
        const refs = await ev(page, () => [...document.querySelectorAll('.k-file-list [data-action="file-pick"]')].map(r => r.dataset.ref));
        ok(s0 === refs[0] && s1 === refs[1], `${th} / file: Cmd+Down on the list is ignored, Down opens the next record`);
        await page.keyboard.press('Enter');
        ok(await ev(page, () => document.activeElement && document.activeElement.classList.contains('k-file')), `${th} / file: Enter on the list moves focus into the open record`);
      }
      if (screen === 'map') {
        const cv = () => ev(page, () => window.__kt.canvas());
        await page.focus('[data-action="map-canvas"]');
        const v0 = await cv();
        await page.keyboard.press('Meta+ArrowLeft'); await page.keyboard.press('Meta+=');
        ok(same(await cv(), v0), `${th} / map: Cmd+Left and Cmd+= do nothing`);
        await page.keyboard.press(']'); const s1 = (await cv()).selected;
        await ev(page, () => window.__kt.aux('[data-action="map-canvas"]', 4)); const s2 = (await cv()).selected;
        await ev(page, () => window.__kt.aux('[data-action="map-canvas"]', 3)); const s3 = (await cv()).selected;
        ok(s1 && s2 && s2 !== s1 && s3 === s1, `${th} / map: mouse buttons 4/3 step the selected site forward and back (${s1}, ${s2}, ${s3})`);
        await page.keyboard.press('0');
        const r0 = await cv();
        await hwheel('[data-action="map-canvas"]', [40]);
        const r1 = await cv();
        ok(r1.lon !== r0.lon && r1.zoom === r0.zoom && r1.lat === r0.lat, `${th} / map: the thumb wheel turns the longitude only (${r0.lon} -> ${r1.lon})`);
        await page.mouse.wheel(0, -200); await frames(page);
        const r2 = await cv();
        ok(r2.zoom > r1.zoom && r2.lon === r1.lon, `${th} / map: wheel up zooms in (${r1.zoom} -> ${r2.zoom})`);
        await page.mouse.wheel(0, 400); await frames(page);
        ok((await cv()).zoom < r2.zoom, `${th} / map: wheel down zooms out`);
        const p = await box('[data-action="map-canvas"]');
        const d0 = await cv();
        await page.mouse.move(p.x, p.y); await page.mouse.down();
        await page.mouse.move(p.x + 40, p.y + 10, { steps: 4 }); await page.mouse.move(p.x + 120, p.y + 30, { steps: 4 });
        await page.mouse.up();
        const d1 = await cv();
        ok(d1.lon !== d0.lon && d1.lat !== d0.lat && d1.selected === d0.selected, `${th} / map: dragging rotates the globe without picking a site (lon ${d0.lon} -> ${d1.lon}, lat ${d0.lat} -> ${d1.lat})`);
      }
    }
  }

  // errors seen anywhere above, per screen
  for (const screen of screens) {
    const mine = errors.filter(e => e.where.startsWith(screen + '/'));
    ok(mine.length === 0, `${screen}: no page errors, console errors or missing wording` + (mine.length ? ': ' + [...new Set(mine.map(e => `[${e.where}] ${e.text}`))].slice(0, 5).join(' | ') : ''));
  }
  const other = errors.filter(e => !screens.some(s => e.where.startsWith(s + '/')));
  ok(other.length === 0, 'no errors while taking pictures' + (other.length ? ': ' + [...new Set(other.map(e => `[${e.where}] ${e.text}`))].slice(0, 5).join(' | ') : ''));
  await ctx.close();

  // ---------------------------------------------------------------- 5. retina
  console.log('\n=== 5. retina ===');
  const ctx2 = await browser.newContext({ viewport: KIT_SIZE, deviceScaleFactor: 2 });
  await ctx2.addInitScript(pageHelpers);
  const page2 = await ctx2.newPage(); watch(page2);
  const backing = () => page2.evaluate(() => [...document.querySelectorAll('canvas')].map(c => { const r = c.getBoundingClientRect(); return { w: c.width, h: c.height, cw: r.width, ch: r.height, dpr: devicePixelRatio }; }));
  const fits = list => list.length > 0 && list.every(b => Math.abs(b.w - b.cw * 2) <= 2 && Math.abs(b.h - b.ch * 2) <= 2);
  for (const screen of ['map', 'console']) {
    where = `${screen}/retina`;
    await kitOpen(page2, server.url, screen, themes[0]);
    let b = await backing();
    ok(fits(b), `retina ${screen}: canvas backing store is twice its CSS size (${b.map(x => `${x.w}x${x.h} for ${x.cw}x${x.ch} css`).join(', ')})`);
    await page2.setViewportSize({ width: 1000, height: 700 });
    await page2.waitForTimeout(200); await page2.evaluate(() => window.__kt.frames());
    b = await backing();
    ok(fits(b), `retina ${screen}: and still after a resize to 1000x700 (${b.map(x => `${x.w}x${x.h} for ${x.cw}x${x.ch} css`).join(', ')})`);
    const painted = await page2.evaluate(() => { const c = document.querySelector('canvas'); const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < x.length; i += 4) if (x[i]) n++; return n / (x.length / 4); });
    ok(painted > 0.05, `retina ${screen}: the canvas is drawn after the resize (${(painted * 100).toFixed(1)}% of pixels painted)`);
    await page2.setViewportSize(KIT_SIZE);
  }
  const rerr = errors.filter(e => e.where.endsWith('/retina'));
  ok(rerr.length === 0, 'retina: no errors' + (rerr.length ? ': ' + rerr.map(e => e.text).slice(0, 3).join(' | ') : ''));
  await ctx2.close();
} catch (err) { problems.push('threw: ' + (err.stack || err.message)); console.log(err.stack || err.message); }
await browser.close(); await server.close();
console.log(`\n${checks} checks, ${problems.length} problem(s), ${notes.length} note(s), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const n of notes.filter(n => !/^baseline/.test(n))) console.log('  note: ' + n);
const made = notes.filter(n => /^baseline/.test(n)).length;
if (made) console.log(`  note: ${made} picture baseline(s) written`);
for (const p of problems) console.log('  ' + p);
process.exit(problems.length ? 1 : 0);
