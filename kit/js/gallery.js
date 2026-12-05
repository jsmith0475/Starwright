// Screen kit: the gallery page (kit/index.html). Shows each kit screen under each theme, for review and for the
// browser suite. A bar along the top picks the screen and the theme; the choice is kept in the address.
//   ?screen=console|roster|map|file|lines   (default console)
//   ?theme=plain|daylight                  (default plain)
//   ?seed=N                                 sample data seed (default 1)
//   ?still=1                                clock held and not ticking, for pictures
// Keys: T cycles the theme, Shift+1..5 picks a screen (plain 1..4 belong to the console's regions).
// Test hook: window.__kit = { screen(), theme(), setScreen(id), setTheme(id), current }  (current = the mounted
// screen's own object, e.g. the console's { state(), step(), select(), hold() }).
import { el, clear } from './dom.js';
import { registerTheme, applyTheme, listThemes, currentTheme, t } from './theme.js';
import { consoleScreen } from './console.js';
import { rosterScreen } from './personcard.js';
import { mapScreen, sampleMapData } from './mapview.js';
import { fileScreen } from './filepanel.js';
import { linesScreen } from './hudlines.js';
import plainTheme from '../themes/plain.js';
import daylightTheme from '../themes/daylight.js';

registerTheme(plainTheme);
registerTheme(daylightTheme);

const GAL_SCREENS = [
  ['console', 'console.title', (root, o) => consoleScreen(root, { seed: o.seed, held: o.still, paused: o.still })],
  ['roster', 'person.list', (root, o) => rosterScreen(root, { seed: o.seed })],
  ['map', 'map.title', (root, o) => mapScreen(root, sampleMapData(o.seed))],
  ['file', 'file.list', (root, o) => fileScreen(root, { seed: o.seed })],
  ['lines', 'lines.title', root => linesScreen(root)],
];

export function startGallery(host) {
  const q = new URLSearchParams(location.search);
  const opts = { seed: Number(q.get('seed')) || 1, still: q.get('still') === '1' };
  let screenId = GAL_SCREENS.some(s => s[0] === q.get('screen')) ? q.get('screen') : 'console';
  let current = null;

  const root = el('div', { class: 'k-root k-gallery' });
  const navLabel = el('span', { class: 'k-label' });
  const screenBtns = GAL_SCREENS.map(([id]) => el('button', { class: 'k-btn', type: 'button', data: { action: 'gallery-screen', id }, on: { click: () => setScreen(id) } }));
  const themeLabel = el('span', { class: 'k-label' });
  const themeBtns = listThemes().map(th => el('button', { class: 'k-btn', type: 'button', data: { action: 'gallery-theme', id: th.id }, on: { click: () => setTheme(th.id) } }));
  const note = el('span', { class: 'k-label k-gallery-note' });
  const bar = el('nav', { class: 'k-gallery-bar' }, navLabel, ...screenBtns, el('span', { class: 'k-console-spacer' }), note, themeLabel, ...themeBtns);
  const stage = el('main', { class: 'k-gallery-stage' });
  root.append(bar, stage);
  clear(host).appendChild(root);

  function renderBar() {
    navLabel.textContent = t('gallery.screens');
    themeLabel.textContent = t('console.theme');
    note.textContent = t('gallery.fiction');
    screenBtns.forEach((b, i) => { b.textContent = t(GAL_SCREENS[i][1]); b.setAttribute('aria-pressed', String(GAL_SCREENS[i][0] === screenId)); });
    themeBtns.forEach(b => { b.textContent = listThemes().find(th => th.id === b.dataset.id).name; b.setAttribute('aria-pressed', String(b.dataset.id === currentTheme().id)); });
    document.title = `${t('gallery.title')}: ${t(GAL_SCREENS.find(s => s[0] === screenId)[1])}`;
  }
  function keep() {
    const u = new URL(location.href);
    u.searchParams.set('screen', screenId); u.searchParams.set('theme', currentTheme().id);
    history.replaceState(null, '', u);
  }
  function setScreen(id) {
    if (current && current.destroy) current.destroy();
    clear(stage);
    screenId = id;
    current = GAL_SCREENS.find(s => s[0] === id)[2](stage, opts);
    api.current = current;
    renderBar(); keep();
  }
  function setTheme(id) { applyTheme(root, id); renderBar(); keep(); }
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 't' || e.key === 'T') {
      const ths = listThemes(); const i = ths.findIndex(th => th.id === currentTheme().id);
      setTheme(ths[(i + 1) % ths.length].id); e.preventDefault();
    } else if (e.shiftKey && /^Digit[1-5]$/.test(e.code)) {
      setScreen(GAL_SCREENS[Number(e.code.slice(5)) - 1][0]); e.preventDefault();
    }
  });

  const api = { screen: () => screenId, theme: () => currentTheme().id, setScreen, setTheme, current: null };
  window.__kit = api;
  applyTheme(root, listThemes().some(th => th.id === q.get('theme')) ? q.get('theme') : 'plain');
  setScreen(screenId);
  return api;
}
