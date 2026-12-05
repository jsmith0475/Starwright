// Screen kit: the operations console. One screen for running a day of departures: a clock that can be held, a
// list of departures, the globe map with the sites, the selected departure's details, and a running log.
// Its arrangement is fixed (the theme changes frames, type, colour and words, never where things are or what they do).
//
//   makeSchedule(seed, sites)        -> departures [{ id, vehicle, site, siteName, open, close, seats, scrub }] (pure)
//   statusAt(dep, minute)            -> 'ready' | 'hold' | 'flying' | 'done' | 'scrubbed' (pure; 'hold' is not used here)
//   fmtClock(minute)                 -> 'Day 1 06:00' style clock text (pure)
//   consoleScreen(root, { seed })    -> { el, state(), step(minutes), select(id), hold(on), destroy() }
//
// Keys anywhere on the screen (not in a text field): Space holds or releases the clock; 1 to 4 move focus to the
// departures, map, details and log; ? shows or hides the key list. On the departures list: Up/Down, Home/End,
// J/K. Mouse buttons 3/4 over the list or details step the selection; the horizontal wheel over the list steps
// one departure per notch. The map keeps its own keys (see mapview.js).
//
// Test hooks: data-screen="console"; data-action="console-hold", "console-help", "dep-pick" (rows, data-id),
// "dep-prev", "dep-next"; data-region="schedule|map|detail|log"; .k-console-clock; .k-console-log li.
import { el, clear } from './dom.js';
import { t, onThemeChange } from './theme.js';
import { rng } from './rng.js';
import { createMap, sampleMapData } from './mapview.js';

const CON_START = 6 * 60;           // the day opens at 06:00
const CON_RATE = 2;                 // simulated minutes per real second while running
const CON_FLIGHT = 9;               // minutes from leaving to arriving
const CON_TONE = { ready: 'ok', hold: 'warn', flying: 'info', done: 'ok', scrubbed: 'alert' };

export function makeSchedule(seed, sites) {
  const r = rng('schedule:' + seed);
  const out = [];
  let open = CON_START + 20;
  for (let i = 0; i < 14; i++) {
    const site = sites[r.int(0, sites.length - 1)];
    const len = r.int(4, 12);
    out.push({
      id: 'dep-' + (i + 1), vehicle: 'L-' + String(r.int(10, 89)), site: site.id, siteName: site.name,
      open, close: open + len, seats: r.int(4, 18) * 4, scrub: r.chance(0.12),
    });
    open += r.int(6, 22);
  }
  return out;
}

export function statusAt(dep, minute) {
  if (minute < dep.close) return 'ready';
  if (dep.scrub) return 'scrubbed';
  return minute < dep.close + CON_FLIGHT ? 'flying' : 'done';
}

function conPad(n) { return String(n).padStart(2, '0'); }
export function fmtClock(minute) {
  const m = Math.floor(minute);
  return `Day ${Math.floor(m / 1440) + 1} ${conPad(Math.floor(m / 60) % 24)}:${conPad(m % 60)}`;
}
function conHM(minute) { const m = Math.floor(minute); return `${conPad(Math.floor(m / 60) % 24)}:${conPad(m % 60)}`; }

export function consoleScreen(root, opts = {}) {
  const seed = opts.seed != null ? opts.seed : 1;
  const mapData = sampleMapData(seed);
  const deps = makeSchedule(seed, mapData.sites);
  let minute = CON_START, held = !!opts.held, current = 0, helpOpen = false;
  const lastStatus = new Map(deps.map(d => [d.id, statusAt(d, minute)]));
  const logItems = [];

  // ---- header
  const title = el('h1');
  const clockLabel = el('span', { class: 'k-label' });
  const clock = el('span', { class: 'k-value k-console-clock', attrs: { 'aria-live': 'off' } });
  const holdBtn = el('button', { class: 'k-btn', type: 'button', data: { action: 'console-hold' }, attrs: { 'aria-pressed': 'false' }, on: { click: () => hold(!held) } });
  const helpBtn = el('button', { class: 'k-btn', type: 'button', data: { action: 'console-help' }, attrs: { 'aria-expanded': 'false' }, on: { click: () => toggleHelp() } });
  const header = el('header', { class: 'k-console-head' }, title, el('span', { class: 'k-console-spacer' }), clockLabel, clock, holdBtn, helpBtn);

  // ---- departures
  const schedHead = el('h2');
  const prevBtn = el('button', { class: 'k-btn', type: 'button', data: { action: 'dep-prev' }, on: { click: () => select(current - 1, true) } });
  const nextBtn = el('button', { class: 'k-btn', type: 'button', data: { action: 'dep-next' }, on: { click: () => select(current + 1, true) } });
  const colHead = el('div', { class: 'k-dep-row k-dep-cols k-label', attrs: { 'aria-hidden': 'true' } });
  const list = el('ul', { class: 'k-list k-dep-list', attrs: { role: 'listbox', tabindex: '0' } });
  const rows = deps.map((d, i) => el('li', {
    class: 'k-row k-dep-row', id: 'k-dep-' + d.id, data: { action: 'dep-pick', id: d.id }, attrs: { role: 'option', 'aria-selected': 'false' },
    on: { click: () => { select(i, true); list.focus({ preventScroll: true }); } },
  }));
  rows.forEach(r => list.appendChild(r));
  const schedule = el('section', { class: 'k-panel k-console-schedule', data: { region: 'schedule' } },
    el('div', { class: 'k-panel-head' }, schedHead, el('span', { class: 'k-console-spacer' }), prevBtn, nextBtn),
    colHead, el('div', { class: 'k-panel-body k-dep-body' }, list));

  // ---- map
  const mapHead = el('h2');
  const mapBody = el('div', { class: 'k-panel-body k-map-body' });
  const mapPanel = el('section', { class: 'k-panel k-console-map', data: { region: 'map' } }, el('div', { class: 'k-panel-head' }, mapHead), mapBody);

  // ---- details
  const detailHead = el('h2');
  const detailBody = el('div', { class: 'k-panel-body k-console-detail-body', attrs: { tabindex: '0', 'aria-live': 'polite' } });
  const detail = el('section', { class: 'k-panel k-console-detail', data: { region: 'detail' } }, el('div', { class: 'k-panel-head' }, detailHead), detailBody);

  // ---- log
  const logHead = el('h2');
  const logList = el('ol', { class: 'k-list k-console-log' });
  const logBody = el('div', { class: 'k-panel-body', attrs: { tabindex: '0' } }, logList);
  const log = el('section', { class: 'k-panel k-console-logpanel', data: { region: 'log' } }, el('div', { class: 'k-panel-head' }, logHead), logBody);

  // ---- help
  const help = el('div', { class: 'k-panel k-console-help', attrs: { role: 'dialog', 'aria-modal': 'false', hidden: true } });

  const screen = el('div', { class: 'k-console', data: { screen: 'console' }, attrs: { tabindex: '-1' } },
    header, el('div', { class: 'k-console-grid' }, schedule, mapPanel, detail, log), help);
  root.appendChild(screen);
  const map = createMap(mapBody, mapData);
  const regions = { 1: list, 2: mapBody.querySelector('canvas'), 3: detailBody, 4: logBody };

  // ---- rendering
  function renderWords() {
    title.textContent = t('console.title');
    clockLabel.textContent = t('console.clock');
    helpBtn.textContent = t('console.help');
    schedHead.textContent = t('console.schedule');
    prevBtn.textContent = t('console.prev'); nextBtn.textContent = t('console.next');
    clear(colHead).append(...['sched.vehicle', 'sched.site', 'sched.window', 'sched.berths', 'sched.status'].map(k => el('span', { text: t(k) })));
    list.setAttribute('aria-label', t('console.schedule'));
    mapHead.textContent = t('console.map');
    detailHead.textContent = t('console.detail');
    logHead.textContent = t('console.log');
    renderHold(); renderRows(); renderDetail(); renderLog(); renderHelp();
  }
  function renderHold() {
    holdBtn.textContent = held ? t('console.release') : t('console.hold');
    holdBtn.setAttribute('aria-pressed', String(held));
    clock.textContent = fmtClock(minute);
  }
  function renderRows() {
    deps.forEach((d, i) => {
      const st = statusAt(d, minute);
      clear(rows[i]).append(
        el('span', { class: 'k-value', text: d.vehicle }), el('span', { text: d.siteName }),
        el('span', { class: 'k-value', text: `${conHM(d.open)}–${conHM(d.close)}` }),
        el('span', { class: 'k-value', text: String(d.seats) }),
        el('span', {}, el('span', { class: 'k-chip', data: { tone: CON_TONE[st] }, text: t('status.' + st) })));
      rows[i].dataset.status = st;
    });
  }
  function renderDetail() {
    const d = deps[current];
    if (!d) { clear(detailBody).appendChild(el('p', { class: 'k-dim', text: t('console.empty') })); return; }
    const st = statusAt(d, minute);
    const field = (k, v, cls) => [el('dt', { class: 'k-label', text: t(k) }), el('dd', { class: cls || '', text: v })];
    clear(detailBody).appendChild(el('dl', { class: 'k-console-fields' },
      field('sched.vehicle', d.vehicle, 'k-value'), field('sched.site', d.siteName),
      field('sched.window', `${conHM(d.open)}–${conHM(d.close)}`, 'k-value'), field('sched.berths', String(d.seats), 'k-value'),
      el('dt', { class: 'k-label', text: t('sched.status') }), el('dd', {}, el('span', { class: 'k-chip', data: { tone: CON_TONE[st] }, text: t('status.' + st) }))));
  }
  function renderLog() {
    clear(logList).append(...logItems.slice(-40).reverse().map(e => el('li', { class: 'k-console-logrow' },
      el('span', { class: 'k-value k-dim', text: conHM(e.minute) }), el('span', { class: 'k-value', text: e.vehicle }),
      el('span', {}, el('span', { class: 'k-chip', data: { tone: CON_TONE[e.status] }, text: t('status.' + e.status) })))));
  }
  function renderHelp() {
    const keys = [['Space', 'console.hold'], ['1–4', 'console.detail'], ['↑ ↓', 'console.next'], ['[ ]', 'map.sites'], ['+ −', 'console.zoomIn'], ['?', 'console.help']];
    clear(help).append(el('div', { class: 'k-panel-head' }, el('h2', { text: t('console.help') })),
      el('dl', { class: 'k-panel-body k-console-keys' }, ...keys.flatMap(([k, w]) => [el('dt', {}, el('span', { class: 'k-kbd', text: k })), el('dd', { text: t(w) })])));
  }

  // ---- behaviour
  function select(i, fromUser) {
    const j = Math.max(0, Math.min(deps.length - 1, i));
    current = j;
    rows.forEach((r, k) => r.setAttribute('aria-selected', String(k === j)));
    list.setAttribute('aria-activedescendant', rows[j].id);
    if (rows[j].scrollIntoView) rows[j].scrollIntoView({ block: 'nearest' });
    prevBtn.disabled = j === 0; nextBtn.disabled = j === deps.length - 1;
    renderDetail();
    if (map.selected() !== deps[j].site) map.select(deps[j].site);
    if (fromUser) {
      screen.dispatchEvent(new CustomEvent('kit:select', { bubbles: true, detail: { kind: 'departure', id: deps[j].id } }));
    }
  }
  function hold(on) { held = !!on; renderHold(); }
  function toggleHelp(force) {
    helpOpen = force != null ? force : !helpOpen;
    help.hidden = !helpOpen; helpBtn.setAttribute('aria-expanded', String(helpOpen));
  }
  function step(mins) {
    minute += mins;
    let changed = false;
    for (const d of deps) {
      const st = statusAt(d, minute);
      if (st !== lastStatus.get(d.id)) { lastStatus.set(d.id, st); logItems.push({ minute, vehicle: d.vehicle, status: st }); changed = true; }
    }
    clock.textContent = fmtClock(minute);
    if (changed) { renderRows(); renderDetail(); renderLog(); }
  }

  const onKey = e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === ' ' && e.target.tagName !== 'BUTTON' && e.target !== regions[2]) { e.preventDefault(); hold(!held); return; }
    if (regions[e.key] && !e.shiftKey) { e.preventDefault(); regions[e.key].focus(); return; }
    if (e.key === '?') { e.preventDefault(); toggleHelp(); return; }
    if (e.key === 'Escape' && helpOpen) { e.preventDefault(); toggleHelp(false); return; }
  };
  const onListKey = e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'j') select(current + 1, true);
    else if (k === 'ArrowUp' || k === 'k') select(current - 1, true);
    else if (k === 'Home') select(0, true);
    else if (k === 'End') select(deps.length - 1, true);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  const onAux = e => { if (e.button === 3) { e.preventDefault(); select(current - 1, true); } else if (e.button === 4) { e.preventDefault(); select(current + 1, true); } };
  const swallow = e => { if (e.button === 3 || e.button === 4) e.preventDefault(); };
  let wheelAcc = 0, wheelTimer = 0;
  const onWheel = e => {
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    if (Math.abs(dx) <= Math.abs(e.deltaY) && !e.shiftKey) return;   // ordinary vertical scroll
    e.preventDefault();
    wheelAcc += dx; clearTimeout(wheelTimer); wheelTimer = setTimeout(() => { wheelAcc = 0; }, 250);
    if (Math.abs(wheelAcc) >= 40) { select(current + Math.sign(wheelAcc), true); wheelAcc = 0; }
  };
  // Keys work right after load (focus on <body>) and anywhere inside the console, but not inside other widgets.
  const onDocKey = e => { if (e.target === document.body || e.target === document.documentElement || screen.contains(e.target)) onKey(e); };
  document.addEventListener('keydown', onDocKey);
  list.addEventListener('keydown', onListKey);
  for (const n of [schedule, detail]) { n.addEventListener('mouseup', onAux); n.addEventListener('mousedown', swallow); n.addEventListener('auxclick', swallow); }
  list.addEventListener('wheel', onWheel, { passive: false });
  const onMapSelect = e => {
    if (!e.detail || e.detail.kind !== 'site') return;
    const i = deps.findIndex((d, k) => k >= current && d.site === e.detail.id);
    const j = i >= 0 ? i : deps.findIndex(d => d.site === e.detail.id);
    if (j >= 0 && j !== current) select(j, false);
  };
  mapPanel.addEventListener('kit:select', onMapSelect);
  const offTheme = onThemeChange(screen, () => renderWords());

  let raf = 0, last = 0;
  const tick = now => {
    if (last && !held) step(Math.min(0.5, (now - last) / 1000) * CON_RATE);
    last = now; raf = requestAnimationFrame(tick);
  };
  if (!opts.paused) raf = requestAnimationFrame(tick);

  renderWords(); renderHelp(); toggleHelp(false); select(0, false);
  return {
    el: screen, map,
    state: () => ({ minute, held, selected: deps[current].id, help: helpOpen, statuses: deps.map(d => statusAt(d, minute)) }),
    step, select: id => select(deps.findIndex(d => d.id === id), true), hold,
    destroy() { cancelAnimationFrame(raf); offTheme(); document.removeEventListener('keydown', onDocKey); map.destroy(); screen.remove(); },
  };
}
