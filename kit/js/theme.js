// Screen kit: themes. A theme is a plain object that carries everything a player sees that is not behaviour:
// colours, type, line weights, frame and corner styles, motion, globe style and every word on screen.
// Screens read it only through CSS custom properties (--k-*), data attributes on the theme root, and t().
// Swapping the theme may change how a screen looks and what it says; it never changes which controls exist,
// their order, what keys and mouse do, or what any action does (tests/e2e/kit.mjs checks that).
//
//   THEME_SCHEMA                  the required keys, per group
//   WORDING_KEYS                  every word a kit screen may show (kept in one list so a theme cannot miss one)
//   validateTheme(theme)          -> [] or a list of problems
//   contrastPairs(theme)          -> [{ name, fg, bg, min }] the text/background pairs that must pass WCAG AA
//   contrastRatio(hexA, hexB)     WCAG 2 contrast ratio
//   registerTheme(theme) / getTheme(id) / listThemes()
//   applyTheme(root, theme)       writes the custom properties and data attributes; fires 'kit:themechange'
//   currentTheme() / t(key, vars) wording of the applied theme; {name} placeholders are filled from vars
//   onThemeChange(node, fn)       calls fn when a theme root holding node is re-themed; the listener removes itself
//                                 once node has been in the page and has left it, so screens need no destroy()
//
// Pure apart from applyTheme, so the Node unit tests import it directly.

export const THEME_SCHEMA = {
  color: ['bg', 'surface', 'surfaceRaised', 'line', 'lineFaint', 'text', 'textDim', 'accent', 'onAccent',
    'ok', 'warn', 'alert', 'info', 'focus', 'globeLine', 'globeLimb', 'globeFill', 'orbit'],
  font: ['body', 'display', 'mono', 'size', 'scale', 'weightBody', 'weightDisplay', 'labelCase', 'labelTracking'],
  line: ['hair', 'thin', 'bold', 'dash'],
  shape: ['radius', 'corner', 'panelBorder', 'density'],
  motion: ['fast', 'slow', 'easing'],
  globe: ['graticule', 'style', 'fill'],
};
export const CORNERS = ['square', 'round', 'cut', 'bracket'];
export const PANEL_BORDERS = ['full', 'top', 'left', 'none'];
export const LABEL_CASES = ['upper', 'none', 'small-caps'];
export const GLOBE_STYLES = ['lines', 'dashed', 'dots'];
export const DENSITIES = ['compact', 'regular', 'roomy'];

export const WORDING_KEYS = [
  // console
  'console.title', 'console.clock', 'console.schedule', 'console.sites', 'console.map', 'console.log', 'console.detail',
  'console.hold', 'console.release', 'console.next', 'console.prev', 'console.zoomIn', 'console.zoomOut', 'console.help',
  'console.theme', 'console.empty',
  // schedule rows
  'sched.vehicle', 'sched.site', 'sched.window', 'sched.status', 'sched.berths',
  'status.ready', 'status.hold', 'status.flying', 'status.done', 'status.scrubbed',
  // file panel
  'file.ref', 'file.source', 'file.release', 'file.date', 'file.pages', 'file.open', 'file.close',
  'file.prev', 'file.next', 'file.list',
  'release.open', 'release.staff', 'release.restricted',
  // person card
  'person.title', 'person.age', 'person.trade', 'person.home', 'person.household', 'person.berth', 'person.notes',
  'person.prev', 'person.next', 'person.unassigned',
  'person.list',
  // map
  'map.title', 'map.sites', 'map.orbits', 'map.reset', 'map.lat', 'map.lon',
  // lines
  'lines.title',
  'lines.less', 'lines.more',
  // gallery
  'gallery.title', 'gallery.screens', 'gallery.fiction',
];

const HEX = /^#[0-9a-fA-F]{6}$/;

export function validateTheme(theme) {
  const out = [];
  if (!theme || typeof theme !== 'object') return ['not an object'];
  if (!/^[a-z][a-z0-9-]*$/.test(theme.id || '')) out.push('id must be lower-case letters, digits and dashes');
  if (!theme.name) out.push('name missing');
  for (const [group, keys] of Object.entries(THEME_SCHEMA)) {
    const g = theme[group];
    if (!g) { out.push(`${group} missing`); continue; }
    for (const k of keys) if (g[k] == null) out.push(`${group}.${k} missing`);
  }
  for (const [k, v] of Object.entries(theme.color || {})) if (!HEX.test(v)) out.push(`color.${k} is not #rrggbb: ${v}`);
  const s = theme.shape || {}, f = theme.font || {}, gl = theme.globe || {}, m = theme.motion || {}, l = theme.line || {};
  if (s.corner && !CORNERS.includes(s.corner)) out.push('shape.corner must be one of ' + CORNERS.join(', '));
  if (s.panelBorder && !PANEL_BORDERS.includes(s.panelBorder)) out.push('shape.panelBorder must be one of ' + PANEL_BORDERS.join(', '));
  if (s.density && !DENSITIES.includes(s.density)) out.push('shape.density must be one of ' + DENSITIES.join(', '));
  if (f.labelCase && !LABEL_CASES.includes(f.labelCase)) out.push('font.labelCase must be one of ' + LABEL_CASES.join(', '));
  if (gl.style && !GLOBE_STYLES.includes(gl.style)) out.push('globe.style must be one of ' + GLOBE_STYLES.join(', '));
  if (gl.graticule != null && !(gl.graticule >= 5 && gl.graticule <= 45 && 180 % gl.graticule === 0)) out.push('globe.graticule must divide 180 and be 5..45');
  if (f.size != null && !(f.size >= 12 && f.size <= 20)) out.push('font.size must be 12..20 px');
  if (m.fast != null && !(m.fast >= 0 && m.fast <= 400)) out.push('motion.fast must be 0..400 ms');
  if (m.slow != null && !(m.slow >= 0 && m.slow <= 1200)) out.push('motion.slow must be 0..1200 ms');
  if (l.dash != null && !(Array.isArray(l.dash) && l.dash.length === 2)) out.push('line.dash must be [on, off]');
  const w = theme.wording || {};
  for (const k of WORDING_KEYS) if (typeof w[k] !== 'string' || !w[k].trim()) out.push(`wording ${k} missing`);
  for (const k of Object.keys(w)) if (!WORDING_KEYS.includes(k)) out.push(`wording ${k} is not a known key`);
  for (const p of contrastPairs(theme)) {
    if (!HEX.test(p.fg) || !HEX.test(p.bg)) continue;
    const r = contrastRatio(p.fg, p.bg);
    if (r < p.min) out.push(`contrast ${p.name} is ${r.toFixed(2)}, needs ${p.min}`);
  }
  return out;
}

/** Text on background pairs a kit screen uses. min 4.5 for text (WCAG AA), 3 for non-text marks and focus rings. */
export function contrastPairs(theme) {
  const c = theme.color || {};
  const P = [];
  for (const bg of ['bg', 'surface', 'surfaceRaised']) {
    for (const fg of ['text', 'textDim', 'accent', 'ok', 'warn', 'alert', 'info']) P.push({ name: `${fg} on ${bg}`, fg: c[fg], bg: c[bg], min: 4.5 });
    P.push({ name: `focus on ${bg}`, fg: c.focus, bg: c[bg], min: 3 });
    P.push({ name: `line on ${bg}`, fg: c.line, bg: c[bg], min: 3 });
  }
  P.push({ name: 'onAccent on accent', fg: c.onAccent, bg: c.accent, min: 4.5 });
  P.push({ name: 'globeLine on bg', fg: c.globeLine, bg: c.bg, min: 3 });
  P.push({ name: 'orbit on bg', fg: c.orbit, bg: c.bg, min: 3 });
  return P;
}

export function hexToRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function lin(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
export function luminance(hex) { const [r, g, b] = hexToRgb(hex); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); }
export function contrastRatio(a, b) { const la = luminance(a), lb = luminance(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); }

/** CIE76 distance in Lab, used by the tests to keep a theme's colours away from look-alike lists. */
export function labDistance(a, b) {
  const lab = hex => {
    const [r, g, b2] = hexToRgb(hex).map(lin);
    let x = (r * 0.4124 + g * 0.3576 + b2 * 0.1805) / 0.95047, y = r * 0.2126 + g * 0.7152 + b2 * 0.0722, z = (r * 0.0193 + g * 0.1192 + b2 * 0.9505) / 1.08883;
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    [x, y, z] = [f(x), f(y), f(z)];
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const p = lab(a), q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

const registry = new Map();
let current = null;
export function registerTheme(theme) {
  const problems = validateTheme(theme);
  if (problems.length) throw new Error(`theme ${theme && theme.id}: ${problems.join('; ')}`);
  registry.set(theme.id, theme);
  if (!current) current = theme;
  return theme;
}
export function getTheme(id) { return registry.get(id) || null; }
export function listThemes() { return [...registry.values()]; }
export function currentTheme() { return current; }

export function t(key, vars) {
  const w = current && current.wording;
  let s = w && w[key];
  if (s == null) { s = key; if (typeof console !== 'undefined') console.warn('kit: no wording for ' + key); }
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  return s;
}

const DENSITY_PAD = { compact: 0.75, regular: 1, roomy: 1.3 };
/** The CSS custom properties a theme sets. Exported so tests can check every one is used by kit.css. */
export function themeVars(theme) {
  const v = {};
  for (const [k, val] of Object.entries(theme.color)) v['--k-' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase())] = val;
  const f = theme.font;
  v['--k-font-body'] = f.body; v['--k-font-display'] = f.display; v['--k-font-mono'] = f.mono;
  v['--k-size'] = f.size + 'px'; v['--k-scale'] = String(f.scale);
  v['--k-weight-body'] = String(f.weightBody); v['--k-weight-display'] = String(f.weightDisplay);
  v['--k-label-tracking'] = f.labelTracking + 'em';
  v['--k-label-transform'] = f.labelCase === 'upper' ? 'uppercase' : 'none';
  v['--k-label-variant'] = f.labelCase === 'small-caps' ? 'all-small-caps' : 'normal';
  const l = theme.line;
  v['--k-hair'] = l.hair + 'px'; v['--k-thin'] = l.thin + 'px'; v['--k-bold'] = l.bold + 'px';
  v['--k-dash-on'] = l.dash[0] + 'px'; v['--k-dash-off'] = l.dash[1] + 'px';
  v['--k-radius'] = theme.shape.radius + 'px';
  v['--k-pad'] = (8 * DENSITY_PAD[theme.shape.density]) + 'px';
  v['--k-fast'] = theme.motion.fast + 'ms'; v['--k-slow'] = theme.motion.slow + 'ms'; v['--k-easing'] = theme.motion.easing;
  return v;
}

export function applyTheme(root, theme) {
  if (typeof theme === 'string') theme = getTheme(theme);
  if (!theme) throw new Error('applyTheme: unknown theme');
  for (const [k, val] of Object.entries(themeVars(theme))) root.style.setProperty(k, val);
  root.dataset.kitTheme = theme.id;
  root.dataset.corner = theme.shape.corner;
  root.dataset.panelBorder = theme.shape.panelBorder;
  root.dataset.density = theme.shape.density;
  root.dataset.globeStyle = theme.globe.style;
  current = theme;
  root.dispatchEvent(new CustomEvent('kit:themechange', { bubbles: true, detail: { theme } }));
  return theme;
}

export function onThemeChange(node, fn) {
  let seen = false;
  const h = e => {
    if (!node.isConnected) { if (seen) document.removeEventListener('kit:themechange', h); return; }
    seen = true;
    if (e.target instanceof Node && e.target.contains(node)) fn(e);
  };
  if (node.isConnected) seen = true;
  else queueMicrotask(() => { if (node.isConnected) seen = true; });
  document.addEventListener('kit:themechange', h);
  return () => document.removeEventListener('kit:themechange', h);
}
