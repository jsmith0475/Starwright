// Screen kit: line primitives for screens. Plain rules, scales, readouts and bar gauges whose look comes only from
// the theme: stroke widths are --k-hair / --k-thin / --k-bold and colours are --k-* properties, all set in
// kit/css/cards.css through the classes below. SVG pieces use percentage positions so text keeps its CSS size at
// any width.
//
//   rule({ ticks, label })                         -> <svg class="k-rule">, a horizontal rule, optional end ticks
//   scale({ min, max, step, value, label, unit, labelEvery })  -> <div class="k-scale"> with a ticked <svg> scale
//   readout({ label, value, unit })                -> <div class="k-readout"> label above a mono value
//   gauge({ label, value, max, tone })             -> <div class="k-gauge" role="meter">; tone ok|warn|alert|info
//   frame(node)                                    -> node, with class k-framed (corner marks follow data-corner)
//   linesScreen(root)                              -> the gallery screen, appended to root
//
// Test hooks: data-screen="lines"; data-action="lines-less" / "lines-more" nudge the sample values.
import { el, svg, clear } from './dom.js';
import { t, onThemeChange } from './theme.js';

export function rule(opts = {}) {
  const { ticks = false, label = null } = opts;
  const h = label ? 22 : 10, y = h - 5;
  const kids = [svg('line', { class: 'k-stroke-thin', x1: '0', y1: y, x2: '100%', y2: y })];
  if (ticks) {
    kids.push(svg('line', { class: 'k-stroke-bold', x1: '0', y1: y - 5, x2: '0', y2: y + 5 }));
    kids.push(svg('line', { class: 'k-stroke-bold', x1: '100%', y1: y - 5, x2: '100%', y2: y + 5 }));
  }
  if (label) kids.push(svg('text', { class: 'k-svg-label', x: ticks ? 6 : 0, y: y - 6 }, label));
  return svg('svg', { class: 'k-rule', width: '100%', height: h, overflow: 'visible', 'aria-hidden': 'true' }, kids);
}

export function scale(opts = {}) {
  const { min = 0, max = 100, step = 10, value = null, label = null, unit = '', labelEvery = 2 } = opts;
  const span = max - min || 1;
  const pct = v => (Math.min(max, Math.max(min, v)) - min) / span * 100;
  const kids = [svg('line', { class: 'k-stroke-thin', x1: '0', y1: 8, x2: '100%', y2: 8 })];
  const n = Math.max(1, Math.round(span / step));
  for (let i = 0; i <= n; i++) {
    const v = min + i * step;
    if (v > max + 1e-9) break;
    const major = i % labelEvery === 0;
    const x = pct(v) + '%';
    kids.push(svg('line', { class: major ? 'k-stroke-thin' : 'k-stroke-hair', x1: x, y1: 8, x2: x, y2: major ? 16 : 13 }));
    if (major) {
      const anchor = i === 0 ? 'start' : (v + step > max + 1e-9 ? 'end' : 'middle');
      kids.push(svg('text', { class: 'k-svg-tick', x, y: 30, 'text-anchor': anchor }, hlFormat(v)));
    }
  }
  if (value != null) {
    kids.push(svg('svg', { class: 'k-scale-mark', x: pct(value) + '%', y: 0, overflow: 'visible' },
      svg('polygon', { points: '-5,0 5,0 0,7' }),
      svg('line', { class: 'k-stroke-bold k-mark-line', x1: 0, y1: 7, x2: 0, y2: 17 })));
  }
  const head = (label || value != null)
    ? el('div', { class: 'k-scale-head' },
      label ? el('span', { class: 'k-label', text: label }) : null,
      value != null ? el('span', { class: 'k-value', text: hlFormat(value) + (unit ? (unit === '\u00b0' ? '' : ' ') + unit : '') }) : null)
    : null;
  return el('div', { class: 'k-scale', attrs: { role: 'img', 'aria-label': `${label || ''} ${value != null ? value : ''} ${unit}`.trim() } },
    head, svg('svg', { class: 'k-scale-svg', width: '100%', height: 34, overflow: 'visible', 'aria-hidden': 'true' }, kids));
}

export function readout({ label = '', value = '', unit = '' } = {}) {
  return el('div', { class: 'k-readout' },
    el('span', { class: 'k-label', text: label }),
    el('span', { class: 'k-readout-value' },
      el('span', { class: 'k-value', text: String(value) }),
      unit ? el('span', { class: 'k-readout-unit', text: unit }) : null));
}

const HL_TONES = ['ok', 'warn', 'alert', 'info'];
export function gauge({ label = '', value = 0, max = 100, tone = 'ok' } = {}) {
  const m = max > 0 ? max : 1;
  const v = Math.min(m, Math.max(0, value));
  const tn = HL_TONES.includes(tone) ? tone : 'ok';
  return el('div', {
    class: 'k-gauge', data: { tone: tn },
    attrs: { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': m, 'aria-valuenow': v },
  },
  el('div', { class: 'k-gauge-head' },
    el('span', { class: 'k-label', text: label }),
    el('span', { class: 'k-value', text: `${hlFormat(v)} / ${hlFormat(m)}` })),
  el('div', { class: 'k-gauge-track' }, el('div', { class: 'k-gauge-fill', style: { width: (v / m * 100) + '%' } })));
}

export function frame(node) { node.classList.add('k-framed'); return node; }

function hlFormat(v) { return Number.isInteger(v) ? String(v) : v.toFixed(1); }

/** Gallery screen: every primitive with sample values; two buttons nudge the values. */
export function linesScreen(root) {
  let level = 3;
  const grid = el('div', { class: 'k-lines-grid' });
  const less = el('button', { class: 'k-btn', type: 'button', data: { action: 'lines-less' }, on: { click: () => nudge(-1) } });
  const more = el('button', { class: 'k-btn', type: 'button', data: { action: 'lines-more' }, on: { click: () => nudge(1) } });
  const title = el('h2');
  const status = el('span', { class: 'k-value k-dim', attrs: { 'aria-live': 'polite' } });
  const section = el('section', { class: 'k-panel k-lines', data: { screen: 'lines' } },
    el('div', { class: 'k-panel-head' }, title, el('span', { class: 'k-lines-spacer' }), status, less, more),
    el('div', { class: 'k-panel-body' }, grid));

  function nudge(d) { level = Math.max(0, Math.min(8, level + d)); render(); }
  function cell(cls, ...kids) { return el('div', { class: 'k-lines-cell ' + (cls || '') }, kids); }
  function render() {
    title.textContent = t('lines.title');
    less.textContent = '− ' + t('lines.less');
    more.textContent = '+ ' + t('lines.more');
    less.disabled = level === 0; more.disabled = level === 8;
    status.textContent = `${level} / 8`;
    const seats = 40 + level * 10;
    clear(grid);
    grid.append(
      cell('wide', rule({}), rule({ ticks: true }), rule({ ticks: true, label: t('console.schedule') })),
      cell('wide', scale({ min: -90, max: 90, step: 15, value: -60 + level * 15, label: t('map.lat'), unit: '°' })),
      cell('wide', scale({ min: 0, max: 120, step: 10, value: seats, label: t('sched.berths') })),
      cell('wide', el('div', { class: 'k-lines-row' },
        readout({ label: t('console.clock'), value: `T-00:${String(14 - level).padStart(2, '0')}:20` }),
        readout({ label: t('sched.window'), value: 12 + level, unit: 'min' }),
        readout({ label: t('sched.berths'), value: seats, unit: '/ 120' }))),
      cell('wide', el('div', { class: 'k-lines-row' },
        gauge({ label: t('status.ready'), value: 20 + level * 10, max: 100, tone: 'ok' }),
        gauge({ label: t('status.hold'), value: 10 + level * 5, max: 60, tone: 'warn' }),
        gauge({ label: t('status.scrubbed'), value: level, max: 8, tone: 'alert' }),
        gauge({ label: t('status.flying'), value: seats, max: 120, tone: 'info' }))),
      cell('wide', frame(el('div', { class: 'k-lines-framed' },
        readout({ label: t('map.lat'), value: (-60 + level * 15).toFixed(1), unit: '°' }),
        readout({ label: t('map.lon'), value: (12.5 + level * 3).toFixed(1), unit: '°' }),
        readout({ label: t('sched.berths'), value: seats })))),
    );
  }
  render();
  hlOnTheme(section, render);
  root.appendChild(section);
  return section;
}

// Re-render words when the theme root that holds this screen is re-themed.
function hlOnTheme(node, fn) {
  onThemeChange(node, () => fn());
}
