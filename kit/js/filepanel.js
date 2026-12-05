// Screen kit: a record viewer. One record (a reference, who wrote it, who may read it, a date and some pages of
// plain text) shown a page at a time in a framed panel, plus a gallery screen with invented operational notes.
//
//   filePanel({ ref, title, source, release, date, pages })  -> <section class="k-panel k-file" tabindex="0">
//       release is 'open' | 'staff' | 'restricted'; pages is a list of strings (blank lines split paragraphs).
//       node.kitFile = { page() -> index, go(i), step(d) }.
//       Keys when the panel has focus: PageUp/PageDown, Left/Right arrows. Mouse buttons 3/4 step pages.
//       Close fires 'kit:close' { kind: 'file', ref } (bubbles).
//   fileScreen(root, { seed })  -> gallery screen: a list of sample records and the open one
//   makeFileRecords(seed, count) -> sample records (pure)
//
// Test hooks: data-screen="file"; data-action="file-prev" / "file-next" / "file-close" / "file-pick".
import { el, clear } from './dom.js';
import { t, onThemeChange } from './theme.js';
import { rng } from './rng.js';

const FP_TONE = { open: 'ok', staff: 'info', restricted: 'warn' };

export function filePanel(rec) {
  const pages = (rec.pages && rec.pages.length) ? rec.pages : [''];
  const release = FP_TONE[rec.release] ? rec.release : 'open';
  let index = 0;

  const title = el('h2', { class: 'k-file-title' });
  const closeBtn = el('button', { class: 'k-btn k-file-close', type: 'button', data: { action: 'file-close' }, on: { click: close } });
  const facts = el('dl', { class: 'k-file-facts' });
  const text = el('div', { class: 'k-file-text', attrs: { 'aria-live': 'polite' } });
  const prev = el('button', { class: 'k-btn', type: 'button', data: { action: 'file-prev' }, on: { click: () => step(-1) } });
  const next = el('button', { class: 'k-btn', type: 'button', data: { action: 'file-next' }, on: { click: () => step(1) } });
  const count = el('span', { class: 'k-value k-file-count' });
  const node = el('section', { class: 'k-panel k-file', attrs: { tabindex: '0', 'aria-label': rec.title || rec.ref } },
    el('div', { class: 'k-panel-head' }, title, closeBtn),
    facts,
    el('div', { class: 'k-panel-body k-file-body' }, text),
    el('div', { class: 'k-file-foot' }, prev, count, next));

  function close() {
    node.dispatchEvent(new CustomEvent('kit:close', { bubbles: true, detail: { kind: 'file', ref: rec.ref } }));
  }
  function go(i) {
    const j = Math.max(0, Math.min(pages.length - 1, i | 0));
    const changed = j !== index;
    index = j;
    renderPage();
    return changed;
  }
  function step(d) { return go(index + d); }
  function fact(key, value) { return [el('dt', { class: 'k-label', text: t(key) }), el('dd', null, value)]; }
  function renderHead() {
    title.textContent = rec.title || rec.ref;
    closeBtn.textContent = t('file.close');
    prev.textContent = '‹ ' + t('file.prev');
    next.textContent = t('file.next') + ' ›';
    clear(facts).append(
      ...fact('file.ref', el('span', { class: 'k-value', text: rec.ref })),
      ...fact('file.source', rec.source || ''),
      ...fact('file.release', el('span', { class: 'k-chip', data: { tone: FP_TONE[release] }, text: t('release.' + release) })),
      ...fact('file.date', el('span', { class: 'k-value', text: rec.date || '' })));
  }
  function renderPage() {
    clear(text);
    for (const para of String(pages[index]).split(/\n\s*\n/)) text.appendChild(el('p', { text: para.trim() }));
    text.parentNode && (text.parentNode.scrollTop = 0);
    count.textContent = t('file.pages', { n: index + 1, total: pages.length });
    prev.disabled = index === 0;
    next.disabled = index === pages.length - 1;
  }
  function render() { renderHead(); renderPage(); }

  node.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || fpTyping(e.target)) return;
    let d = 0;
    if (e.key === 'PageDown' || e.key === 'ArrowRight') d = 1;
    else if (e.key === 'PageUp' || e.key === 'ArrowLeft') d = -1;
    else if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (!d) return;
    e.preventDefault();
    step(d);
  });
  node.addEventListener('mouseup', e => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault(); e.stopPropagation();
    step(e.button === 3 ? -1 : 1);
  });
  node.addEventListener('auxclick', e => { if (e.button === 3 || e.button === 4) e.preventDefault(); });

  render();
  fpOnTheme(node, render);
  node.kitFile = { page: () => index, go, step };
  return node;
}

function fpTyping(t0) {
  return !!t0 && (t0.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t0.tagName));
}
function fpOnTheme(node, fn) { onThemeChange(node, () => fn()); }

// ---- sample records (pure) ----
const FP_SOURCES = ['Pad 2 crew lead', 'Weather desk', 'Ground maintenance', 'Range safety', 'Fuel farm', 'Tower', 'Medical bay', 'Catering'];
const FP_TOPICS = [
  {
    title: 'Morning weather check',
    lines: [
      'Wind at the pad was {w} knots at {h}:00, under the limit of 20.',
      'Cloud base around {c} metres and lifting. No lightning within 40 km.',
      'Next balloon goes up at {h2}:30. We will call again if the upper winds change.',
      'Sea state is moderate. The recovery boats can stay on station.',
      'Rain is likely after {h3}:00. Covers for the access arm are ready.',
    ],
  },
  {
    title: 'Launch timing moved',
    lines: [
      'The {h}:{m} slot is moved back by {d} minutes to let the second tanker finish.',
      'Boarding starts 90 minutes before the new time. Buses leave the hall every ten minutes.',
      'Families travelling together board in one group. Please keep bags under 12 kg.',
      'The later slot still fits inside the window. No other flights change.',
      'Tower will confirm the time again at the one hour mark.',
    ],
  },
  {
    title: 'Maintenance notes, access arm',
    lines: [
      'Hinge {n} on the access arm was greased and checked. Movement is smooth.',
      'One handrail bolt was loose and has been replaced.',
      'The lift on level {n2} is slow between floors. A technician is booked for {h}:00.',
      'Lights on the walkway were swapped for spares. Two spares remain.',
      'Next full inspection is due in {d} days.',
    ],
  },
  {
    title: 'Fuel farm daily report',
    lines: [
      'Tank {n} is at {p} percent. The second tanker arrives at {h}:00.',
      'Pressure readings are steady. The relief valve test passed.',
      'One hose has a worn sleeve and is tagged out until replaced.',
      'Staff on the night shift: {n2}. All signed in on time.',
      'No spills reported this week.',
    ],
  },
  {
    title: 'Catering and water',
    lines: [
      'Meals for {p}0 travellers are packed for the {h}:00 flight.',
      'Vegetarian and allergy meals are marked with a green label.',
      'Drinking water stock is good for {d} days at current use.',
      'The hall kitchen closes at {h3}:00 for cleaning.',
      'Please return empty crates to the loading bay.',
    ],
  },
];

export function makeFileRecords(seed, count = 8) {
  const r = rng(seed);
  const out = [];
  const releases = ['open', 'staff', 'restricted'];
  for (let i = 0; i < count; i++) {
    const topic = FP_TOPICS[i % FP_TOPICS.length];
    const vars = () => ({
      w: r.int(4, 18), h: String(r.int(5, 18)).padStart(2, '0'), h2: String(r.int(6, 19)).padStart(2, '0'),
      h3: String(r.int(12, 22)), m: String(r.int(0, 5) * 10).padStart(2, '0'), c: r.int(6, 30) * 100, d: r.int(2, 40),
      n: r.int(1, 6), n2: r.int(2, 9), p: r.int(30, 98),
    });
    const pageCount = r.int(2, 4);
    const pages = [];
    for (let p = 0; p < pageCount; p++) {
      const v = vars();
      const paras = [], used = new Set();
      const nParas = r.int(2, 3);
      for (let q = 0; q < nParas; q++) {
        const fresh = topic.lines.filter(x => !used.has(x));
        const from = fresh.length >= 2 ? fresh : topic.lines;
        const a = r.pick(from), b = r.pick(from.filter(x => x !== a));
        used.add(a); used.add(b);
        paras.push((b ? a + ' ' + b : a).replace(/\{(\w+)\}/g, (m, k) => String(v[k])));
      }
      pages.push(paras.join('\n\n'));
    }
    const day = r.int(1, 28), month = r.int(1, 12);
    out.push({
      ref: `OPS-${String(r.int(100, 999))}-${String.fromCharCode(65 + i)}`,
      title: topic.title,
      source: r.pick(FP_SOURCES),
      release: r.pick(releases),
      date: `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')} ${String(r.int(5, 22)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}`,
      pages,
    });
  }
  return out;
}

/** Gallery screen: a list of sample records on the left, the open record on the right. */
export function fileScreen(root, opts = {}) {
  const records = makeFileRecords(opts.seed != null ? opts.seed : 'files', 8);
  let current = 0;
  const heading = el('h2');
  const list = el('ul', { class: 'k-list k-file-list', attrs: { role: 'listbox', tabindex: '0' } });
  const slot = el('div', { class: 'k-file-slot' });
  const section = el('section', { class: 'k-panel k-file-screen', data: { screen: 'file' } },
    el('div', { class: 'k-panel-head' }, heading),
    el('div', { class: 'k-file-split' }, el('div', { class: 'k-file-side' }, list), slot));

  const rows = records.map((rec, i) => {
    const li = el('li', {
      class: 'k-row', id: `k-file-row-${i}`, data: { action: 'file-pick', ref: rec.ref },
      attrs: { role: 'option', 'aria-selected': 'false' },
      on: { click: () => open(i) },
    },
    el('div', { class: 'k-file-row-title', text: rec.title }),
    el('div', { class: 'k-file-row-meta' }, el('span', { class: 'k-value k-dim', text: rec.ref }), el('span', { class: 'k-dim', text: rec.date })));
    list.appendChild(li);
    return li;
  });

  function open(i, focusPanel) {
    current = Math.max(0, Math.min(records.length - 1, i));
    rows.forEach((r0, j) => r0.setAttribute('aria-selected', String(j === current)));
    list.setAttribute('aria-activedescendant', rows[current].id);
    rows[current].scrollIntoView({ block: 'nearest' });
    const panel = filePanel(records[current]);
    clear(slot).appendChild(panel);
    if (focusPanel) panel.focus();
    section.dispatchEvent(new CustomEvent('kit:select', { bubbles: true, detail: { kind: 'file', id: records[current].ref } }));
  }
  function empty() {
    rows.forEach(r0 => r0.setAttribute('aria-selected', 'false'));
    clear(slot).appendChild(el('p', { class: 'k-dim k-file-empty', text: t('console.empty') }));
    list.focus();
  }
  function renderWords() {
    heading.textContent = t('file.list');
    list.setAttribute('aria-label', t('file.list'));
    const e0 = slot.querySelector('.k-file-empty'); if (e0) e0.textContent = t('console.empty');
  }
  list.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    let i = null;
    if (k === 'ArrowDown') i = current + 1; else if (k === 'ArrowUp') i = current - 1;
    else if (k === 'Home') i = 0; else if (k === 'End') i = records.length - 1;
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); open(current, true); return; }
    if (i == null) return;
    e.preventDefault();
    open(i);
  });
  section.addEventListener('kit:close', e => { if (e.detail && e.detail.kind === 'file') empty(); });

  renderWords();
  fpOnTheme(section, renderWords);
  root.appendChild(section);
  open(0);
  return section;
}
