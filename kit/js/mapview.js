// Screen kit: globe map widget. A focusable canvas showing an orthographic globe with a graticule, orbit rings and
// sites, plus a small toolbar and a readout of the view centre. All colours, line widths, dashes and faces come
// from --k-* custom properties read at draw time; it redraws on 'kit:themechange' and on resize (DPR-correct).
//
// Exports
//   createMap(container, { sites, orbits, view }) -> { el, select(id), selected(), setView(v), view(), zoomBy(f),
//                                                     reset(), destroy() }
//   mapScreen(root, data)                          -> { el, map } a full-size framed panel for the gallery
//   sampleMapData(seed)                            -> { sites, orbits, view } neutral sample data
//   MAP_ZOOM_MIN, MAP_ZOOM_MAX
//
// Input (canvas focused): arrows rotate 5 deg (shift 15), + or = zoom in, - zoom out, 0 reset, Enter or Space selects
// the site nearest the centre, [ and ] step the selected site. Drag rotates; wheel deltaY zooms; wheel deltaX or
// shift+wheel turns longitude (thumb wheel); ctrl+wheel (pinch) zooms; click picks a site; mouse buttons 3/4 step
// previous/next site. Selection fires a bubbling CustomEvent 'kit:select' with detail { kind: 'site', id }.
//
// Test hooks: data-screen="map" (mapScreen root), .k-map (widget root), canvas data-action="map-canvas" with
// data-lat, data-lon, data-zoom, data-selected kept current; buttons data-action="map-zoom-in", "map-zoom-out",
// "map-reset"; readout .k-map-readout.

import { el } from './dom.js';
import { t, currentTheme } from './theme.js';
import { rng } from './rng.js';
import { GLOBE_DEG, normView, project, unproject, graticule, orbitPath, nearestSite } from './globe.js';

export const MAP_ZOOM_MIN = 0.6;
export const MAP_ZOOM_MAX = 6;
const MAP_PICK_PX = 12;      // click / tap hit radius in CSS pixels
const MAP_SITE_PX = 6;       // site square size in CSS pixels

function mapClampZoom(z) { return Math.max(MAP_ZOOM_MIN, Math.min(MAP_ZOOM_MAX, z)); }
function mapFmt(v) { return (v < 0 ? '\u2212' : '+') + Math.abs(v).toFixed(1) + '\u00b0'; }

export function createMap(container, opts = {}) {
  const sites = (opts.sites || []).slice();
  const orbits = (opts.orbits || []).slice();
  const home = normView(opts.view || { lat: 20, lon: 0, zoom: 1 });
  let view = { ...home };
  let selectedId = null;

  const btn = (action, key, glyph) => el('button', {
    class: 'k-btn k-map-btn', type: 'button', data: { action }, attrs: { 'aria-label': t(key), title: t(key) },
  }, glyph ? el('span', { attrs: { 'aria-hidden': 'true' } }, glyph) : t(key));
  const bZoomIn = btn('map-zoom-in', 'console.zoomIn', '+');
  const bZoomOut = btn('map-zoom-out', 'console.zoomOut', '−');
  const bReset = btn('map-reset', 'map.reset');
  const latLabel = el('span', { class: 'k-label' }), latValue = el('span', { class: 'k-value' });
  const lonLabel = el('span', { class: 'k-label' }), lonValue = el('span', { class: 'k-value' });
  const readout = el('div', { class: 'k-map-readout', attrs: { 'aria-live': 'polite' } }, latLabel, latValue, lonLabel, lonValue);
  const bar = el('div', { class: 'k-map-bar' }, bZoomIn, bZoomOut, bReset, readout);
  const canvas = el('canvas', {
    class: 'k-map-canvas', data: { action: 'map-canvas' },
    attrs: { role: 'application', tabindex: '0', 'aria-label': t('map.title') },
  });
  const stage = el('div', { class: 'k-map-stage' }, canvas);
  const root = el('div', { class: 'k-map' }, bar, stage);
  container.appendChild(root);
  const ctx = canvas.getContext('2d');

  // ---- geometry: CSS pixel size, globe radius in CSS pixels at the current zoom
  let cssW = 0, cssH = 0, dpr = 1;
  const radius = () => Math.max(10, Math.min(cssW, cssH) / 2 * 0.86) * view.zoom;
  const toPx = p => [cssW / 2 + p.x * radius(), cssH / 2 - p.y * radius()];
  const fromPx = (px, py) => ({ x: (px - cssW / 2) / radius(), y: (cssH / 2 - py) / radius() });

  function resize() {
    const r = stage.getBoundingClientRect();
    dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    cssW = Math.max(1, Math.round(r.width)); cssH = Math.max(1, Math.round(r.height));
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    draw();
  }

  // ---- drawing
  let raf = 0;
  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; draw(); });
  }

  function draw() {
    if (!cssW || !cssH) return;
    const cs = getComputedStyle(canvas);
    const v = name => cs.getPropertyValue(name).trim();
    const num = (name, dflt) => { const n = parseFloat(v(name)); return Number.isFinite(n) ? n : dflt; };
    const theme = currentTheme();
    const styleHost = canvas.closest('[data-globe-style]');
    const style = (styleHost && styleHost.dataset.globeStyle) || 'lines';
    const fill = theme && theme.globe ? !!theme.globe.fill : true;
    const step = theme && theme.globe && theme.globe.graticule ? theme.globe.graticule : 15;
    const hair = num('--k-hair', 1), thin = num('--k-thin', 1), bold = num('--k-bold', 2);
    const dash = [num('--k-dash-on', 4), num('--k-dash-off', 3)];
    const R = radius(), cx = cssW / 2, cy = cssH / 2;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';

    const path = run => { run.forEach((p, i) => { const [x, y] = toPx(p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); };

    // globe body
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI);
    if (fill) { ctx.fillStyle = v('--k-globe-fill'); ctx.fill(); }

    // orbit runs behind the planet, faint and dashed, seen through the body so the whole ring reads
    const orbitRuns = orbits.map(o => orbitPath(o, view, 240));
    ctx.save();
    ctx.strokeStyle = v('--k-orbit'); ctx.lineWidth = thin;
    ctx.globalAlpha = 0.45; ctx.setLineDash(dash);
    ctx.beginPath(); for (const o of orbitRuns) for (const run of o.back) path(run); ctx.stroke();
    ctx.restore();

    // graticule, clipped to the disc
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.clip();
    ctx.strokeStyle = v('--k-globe-line'); ctx.fillStyle = v('--k-globe-line'); ctx.lineWidth = hair;
    const lines = graticule(step, view, 2);
    if (style === 'dots') {
      const dotGap = Math.max(4, dash[0] + dash[1]) / R; // spacing in globe radii
      const dotR = Math.max(0.75, hair);
      for (const run of lines) {
        let acc = dotGap;
        for (let i = 1; i < run.length; i++) {
          const a = run[i - 1], b = run[i];
          const seg = Math.hypot(b.x - a.x, b.y - a.y);
          while (acc <= seg) {
            const f = seg ? acc / seg : 0;
            const [x, y] = toPx({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
            ctx.fillRect(x - dotR, y - dotR, dotR * 2, dotR * 2);
            acc += dotGap;
          }
          acc -= seg;
        }
      }
    } else {
      if (style === 'dashed') ctx.setLineDash(dash);
      ctx.beginPath(); for (const run of lines) path(run); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // limb
    ctx.strokeStyle = v('--k-globe-limb'); ctx.lineWidth = bold;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke();

    // orbits in front
    ctx.strokeStyle = v('--k-orbit'); ctx.lineWidth = Math.max(thin, bold * 0.75);
    ctx.beginPath(); for (const o of orbitRuns) for (const run of o.front) path(run); ctx.stroke();

    // sites: plain squares with names
    const size = num('--k-size', 14);
    ctx.font = `${v('--k-weight-body') || 400} ${Math.round(size * 0.86)}px ${v('--k-font-body') || 'sans-serif'}`;
    ctx.textBaseline = 'middle';
    const accent = v('--k-accent'), text = v('--k-text'), halo = fill ? v('--k-globe-fill') : v('--k-bg');
    const ringR = MAP_SITE_PX + bold + 2;
    const shown = [];
    for (const s of sites) {
      const p = project(s.lat, s.lon, view);
      if (p.visible) shown.push({ s, xy: toPx(p) });
    }
    // squares first, then labels over a knock-out in the ground colour so lines never run through words
    ctx.fillStyle = accent;
    for (const { xy: [x, y] } of shown) ctx.fillRect(Math.round(x - MAP_SITE_PX / 2), Math.round(y - MAP_SITE_PX / 2), MAP_SITE_PX, MAP_SITE_PX);
    ctx.lineWidth = Math.max(2, bold * 1.5); ctx.strokeStyle = halo; ctx.fillStyle = text;
    for (const { s, xy: [x, y] } of shown) {
      const lx = x + (s.id === selectedId ? ringR + 4 : MAP_SITE_PX / 2 + 4);
      const label = s.name || s.id;
      ctx.strokeText(label, lx, y); ctx.fillText(label, lx, y);
    }
    const sel = shown.find(o => o.s.id === selectedId);
    if (sel) {
      ctx.strokeStyle = v('--k-focus'); ctx.lineWidth = bold;
      ctx.beginPath(); ctx.arc(sel.xy[0], sel.xy[1], ringR, 0, 2 * Math.PI); ctx.stroke();
    }
  }

  // ---- state changes
  function sync() {
    latLabel.textContent = t('map.lat'); lonLabel.textContent = t('map.lon');
    latValue.textContent = mapFmt(view.lat); lonValue.textContent = mapFmt(view.lon);
    canvas.dataset.lat = view.lat.toFixed(3); canvas.dataset.lon = view.lon.toFixed(3); canvas.dataset.zoom = view.zoom.toFixed(3);
    canvas.dataset.selected = selectedId || '';
    schedule();
  }
  function setView(nv) {
    const merged = { ...view, ...(nv || {}) };
    view = normView({ ...merged, zoom: mapClampZoom(Number(merged.zoom) || 1) });
    sync();
  }
  function rotate(dLat, dLon) { setView({ lat: view.lat + dLat, lon: view.lon + dLon }); }
  function zoomBy(f) { setView({ zoom: view.zoom * f }); }
  function reset() { view = { ...home }; sync(); }
  function select(id, recentre) {
    const s = sites.find(x => x.id === id);
    if (!s) return false;
    if (recentre) view = normView({ lat: s.lat, lon: s.lon, zoom: view.zoom });
    const changed = selectedId !== id;
    selectedId = id;
    sync();
    if (changed) root.dispatchEvent(new CustomEvent('kit:select', { bubbles: true, detail: { kind: 'site', id } }));
    return true;
  }
  function step(d) {
    if (!sites.length) return;
    const i = sites.findIndex(s => s.id === selectedId);
    const next = i < 0 ? (d > 0 ? 0 : sites.length - 1) : (i + d + sites.length) % sites.length;
    select(sites[next].id, true);
  }
  function pickAt(px, py, maxPx) {
    const q = fromPx(px, py);
    return nearestSite(q.x, q.y, sites, view, maxPx / radius());
  }

  // ---- toolbar
  bZoomIn.addEventListener('click', () => zoomBy(1.25));
  bZoomOut.addEventListener('click', () => zoomBy(1 / 1.25));
  bReset.addEventListener('click', () => reset());

  // ---- keyboard
  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const big = e.shiftKey ? 15 : 5;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': rotate(0, -big); break;
      case 'ArrowRight': rotate(0, big); break;
      case 'ArrowUp': rotate(big, 0); break;
      case 'ArrowDown': rotate(-big, 0); break;
      case '+': case '=': zoomBy(1.25); break;
      case '-': case '_': zoomBy(1 / 1.25); break;
      case '0': reset(); break;
      case 'Enter': case ' ': { const hit = nearestSite(0, 0, sites, view, Infinity); if (hit) select(hit.site.id); break; }
      case '[': step(-1); break;
      case ']': step(1); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  }
  canvas.addEventListener('keydown', onKey);

  // ---- pointer: drag to rotate, click to pick
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    canvas.focus({ preventScroll: true });
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lat: view.lat, lon: view.lon, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    const k = 1 / radius() / GLOBE_DEG; // degrees per pixel at the centre
    setView({ lat: drag.lat + dy * k, lon: drag.lon - dx * k });
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const wasClick = !drag.moved;
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (wasClick && e.type === 'pointerup') {
      const r = canvas.getBoundingClientRect();
      const hit = pickAt(e.clientX - r.left, e.clientY - r.top, MAP_PICK_PX);
      if (hit) select(hit.site.id);
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // mouse buttons 3 and 4 (back / forward) step the selected site; stop the browser from navigating
  canvas.addEventListener('mouseup', e => {
    if (e.button === 3) { e.preventDefault(); step(-1); } else if (e.button === 4) { e.preventDefault(); step(1); }
  });
  canvas.addEventListener('auxclick', e => { if (e.button === 3 || e.button === 4) e.preventDefault(); });

  // wheel: deltaY zooms, deltaX (thumb wheel) or shift+wheel turns longitude, ctrl+wheel (pinch) zooms
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    let dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.ctrlKey) { zoomBy(Math.exp(-dy * 0.01)); return; }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    if (dx) rotate(0, dx * 0.1 / view.zoom);
    if (dy) zoomBy(Math.exp(-dy * 0.0015));
  }, { passive: false });

  // ---- theme and size
  const onTheme = () => { bZoomIn.setAttribute('aria-label', t('console.zoomIn')); bZoomIn.title = t('console.zoomIn');
    bZoomOut.setAttribute('aria-label', t('console.zoomOut')); bZoomOut.title = t('console.zoomOut');
    bReset.textContent = t('map.reset'); bReset.setAttribute('aria-label', t('map.reset')); bReset.title = t('map.reset');
    canvas.setAttribute('aria-label', t('map.title'));
    sync(); };
  document.addEventListener('kit:themechange', onTheme);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
  if (ro) ro.observe(stage);
  const mq = typeof matchMedia !== 'undefined' ? matchMedia(`(resolution: ${(typeof window !== 'undefined' && window.devicePixelRatio) || 1}dppx)`) : null;
  const onDpr = () => resize();
  if (mq && mq.addEventListener) mq.addEventListener('change', onDpr);

  sync();
  resize();

  return {
    el: root,
    select: id => select(id, false),
    selected: () => selectedId,
    setView,
    view: () => ({ ...view }),
    zoomBy,
    reset,
    destroy() {
      document.removeEventListener('kit:themechange', onTheme);
      if (ro) ro.disconnect();
      if (mq && mq.removeEventListener) mq.removeEventListener('change', onDpr);
      if (raf) cancelAnimationFrame(raf);
      root.remove();
    },
  };
}

export function mapScreen(root, data) {
  const d = data || sampleMapData(1);
  const head = el('div', { class: 'k-panel-head' }, el('h2', { text: t('map.title') }));
  const body = el('div', { class: 'k-panel-body k-map-body' });
  const panel = el('section', { class: 'k-panel k-map-screen', data: { screen: 'map' } }, head, body);
  root.appendChild(panel);
  const map = createMap(body, d);
  const title = head.firstChild;
  const onTheme = () => { title.textContent = t('map.title'); };
  document.addEventListener('kit:themechange', onTheme);
  const destroy = map.destroy;
  map.destroy = () => { document.removeEventListener('kit:themechange', onTheme); destroy(); panel.remove(); };
  return { el: panel, map };
}

// Plausible coastal spots, given as data only. Each sample site is jittered a little around one of them.
const MAP_COAST = [
  [27.9, -82.6], [36.8, -76.0], [34.0, -118.5], [47.6, -122.4], [-23.0, -43.2], [-34.6, -58.4], [-12.1, -77.1],
  [38.7, -9.2], [43.3, 5.4], [57.5, -4.2], [-33.9, 18.4], [5.6, -0.2], [-6.8, 39.3], [25.3, 55.3], [13.1, 80.3],
  [1.3, 103.8], [22.3, 114.2], [35.2, 139.8], [-33.9, 151.2], [-36.8, 174.8], [64.1, -21.9], [-31.9, 115.9],
];
export function sampleMapData(seed = 1) {
  const r = rng(seed);
  const pool = MAP_COAST.slice();
  const n = r.int(8, 10);
  const sites = [];
  for (let i = 0; i < n; i++) {
    const [lat, lon] = pool.splice(r.int(0, pool.length - 1), 1)[0];
    sites.push({ id: 'site-' + (i + 1), name: 'Site ' + (i + 1),
      lat: +(lat + (r.next() - 0.5) * 0.6).toFixed(2), lon: +(lon + (r.next() - 0.5) * 0.6).toFixed(2) });
  }
  const orbits = [
    { id: 'orbit-1', incDeg: r.int(25, 40) + 0.5, raanDeg: r.int(0, 359), altKm: r.int(300, 450) },
    { id: 'orbit-2', incDeg: r.int(50, 65), raanDeg: r.int(0, 359), altKm: r.int(500, 900) },
    { id: 'orbit-3', incDeg: r.int(86, 99), raanDeg: r.int(0, 359), altKm: r.int(600, 1200) },
  ];
  const first = sites[0];
  return { sites, orbits, view: { lat: Math.round(first.lat), lon: Math.round(first.lon), zoom: 1 } };
}
