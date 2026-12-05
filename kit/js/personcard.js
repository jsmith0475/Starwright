// Screen kit: a card for one traveller and a roster screen to page through them. The badge is a plain shape in
// the theme's accent with the person's initials: no faces, photos or insignia.
//
//   personBadge(person)          -> <svg class="k-badge"> initials in a circle, square or hexagon (from the id)
//   personCard(person)           -> <article class="k-card k-person"> name, badge and labelled fields
//   rosterScreen(root, { seed }) -> gallery screen: a list of 24 people and the selected person's card
//       Keys on the list: Up/Down, Home/End. Mouse buttons 3/4 and the prev/next buttons step people. The wheel
//       scrolls the list; a horizontal wheel (MX thumb wheel, or shift+wheel) steps one person per notch.
//       Fires 'kit:select' { kind: 'person', id } (bubbles) when the selection changes.
//
// Test hooks: data-screen="roster"; data-action="person-prev" / "person-next" / "person-pick".
import { el, svg, clear } from './dom.js';
import { t, onThemeChange } from './theme.js';
import { hashString } from './rng.js';
import { makePeople } from './people.js';

const PC_SHAPES = ['circle', 'square', 'hexagon'];

export function personBadge(person) {
  const shape = PC_SHAPES[hashString(person.id) % PC_SHAPES.length];
  let body;
  if (shape === 'circle') body = svg('circle', { class: 'k-badge-shape', cx: 32, cy: 32, r: 30 });
  else if (shape === 'square') body = svg('rect', { class: 'k-badge-shape', x: 4, y: 4, width: 56, height: 56 });
  else body = svg('polygon', { class: 'k-badge-shape', points: '32,2 58,17 58,47 32,62 6,47 6,17' });
  const initials = (person.given[0] || '') + (person.family[0] || '');
  return svg('svg', { class: 'k-badge', viewBox: '0 0 64 64', width: 64, height: 64, 'aria-hidden': 'true' },
    body, svg('text', { class: 'k-badge-text', x: 32, y: 33, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, initials));
}

export function personCard(person) {
  const field = (key, value, cls) => [el('dt', { class: 'k-label', text: t(key) }), el('dd', { class: cls || null }, value)];
  const seat = person.seat
    ? el('span', { class: 'k-value', text: person.seat })
    : el('span', { class: 'k-chip', data: { tone: 'info' }, text: t('person.unassigned') });
  return el('article', { class: 'k-card k-person', data: { person: person.id }, attrs: { 'aria-label': `${person.given} ${person.family}` } },
    el('header', { class: 'k-person-head' },
      personBadge(person),
      el('div', { class: 'k-person-name' },
        el('span', { class: 'k-label', text: t('person.title') }),
        el('h3', { text: `${person.given} ${person.family}` }),
        el('span', { class: 'k-value k-dim', text: person.id }))),
    el('dl', { class: 'k-person-facts' },
      field('person.age', el('span', { class: 'k-value', text: String(person.age) })),
      field('person.trade', person.trade),
      field('person.home', person.home),
      field('person.household', el('span', { class: 'k-value', text: String(person.household) })),
      field('person.berth', seat),
      field('person.notes', person.notes || '\u00b7', 'k-person-notes' + (person.notes ? '' : ' k-dim'))));
}

const PC_WHEEL_STEP = 40;   // px of horizontal wheel per person; a thumb wheel notch is about this much
const PC_WHEEL_IDLE = 250;  // ms with no horizontal wheel before the leftover is dropped

export function rosterScreen(root, opts = {}) {
  const people = makePeople(opts.seed != null ? opts.seed : 'roster', 24);
  let current = 0;
  const heading = el('h2');
  const count = el('span', { class: 'k-value k-dim k-roster-count' });
  const prev = el('button', { class: 'k-btn', type: 'button', data: { action: 'person-prev' }, on: { click: () => select(current - 1) } });
  const next = el('button', { class: 'k-btn', type: 'button', data: { action: 'person-next' }, on: { click: () => select(current + 1) } });
  const list = el('ul', { class: 'k-list k-roster-list', attrs: { role: 'listbox', tabindex: '0' } });
  const slot = el('div', { class: 'k-roster-slot' });
  const section = el('section', { class: 'k-panel k-roster', data: { screen: 'roster' } },
    el('div', { class: 'k-panel-head' }, heading, el('span', { class: 'k-roster-spacer' }), count, prev, next),
    el('div', { class: 'k-roster-split' }, list, slot));

  const rows = people.map((p, i) => {
    const li = el('li', {
      class: 'k-row k-roster-row', id: `k-roster-row-${p.id}`, data: { action: 'person-pick', id: p.id },
      attrs: { role: 'option', 'aria-selected': 'false' },
      on: { click: () => { select(i); list.focus({ preventScroll: true }); } },
    },
    el('span', { class: 'k-roster-name', text: `${p.family}, ${p.given}` }),
    el('span', { class: 'k-value k-dim k-roster-seat', text: p.seat || '·' }));
    list.appendChild(li);
    return li;
  });

  function select(i) {
    const j = Math.max(0, Math.min(people.length - 1, i));
    const changed = j !== current || !slot.firstChild;
    current = j;
    rows.forEach((r, k) => r.setAttribute('aria-selected', String(k === j)));
    list.setAttribute('aria-activedescendant', rows[j].id);
    if (rows[j].scrollIntoView) rows[j].scrollIntoView({ block: 'nearest' });
    clear(slot).appendChild(personCard(people[j]));
    prev.disabled = j === 0; next.disabled = j === people.length - 1;
    count.textContent = `${j + 1} / ${people.length}`;
    if (changed) section.dispatchEvent(new CustomEvent('kit:select', { bubbles: true, detail: { kind: 'person', id: people[j].id } }));
  }
  function renderWords() {
    heading.textContent = t('person.list');
    list.setAttribute('aria-label', t('person.list'));
    prev.textContent = '‹ ' + t('person.prev');
    next.textContent = t('person.next') + ' ›';
    if (slot.firstChild) clear(slot).appendChild(personCard(people[current]));
  }

  list.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let i = null;
    if (e.key === 'ArrowDown') i = current + 1; else if (e.key === 'ArrowUp') i = current - 1;
    else if (e.key === 'Home') i = 0; else if (e.key === 'End') i = people.length - 1;
    if (i == null) return;
    e.preventDefault();
    select(i);
  });
  section.addEventListener('mouseup', e => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    select(current + (e.button === 3 ? -1 : 1));
  });
  section.addEventListener('auxclick', e => { if (e.button === 3 || e.button === 4) e.preventDefault(); });

  // Horizontal wheel steps people; vertical wheel is left alone so the list scrolls as usual.
  let acc = 0, lastWheel = 0;
  section.addEventListener('wheel', e => {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    let dx = e.deltaX * unit;
    if (!dx && e.shiftKey) dx = e.deltaY * unit;
    if (!dx || Math.abs(dx) < Math.abs(e.deltaY * unit) && !e.shiftKey) return;
    e.preventDefault();
    const now = e.timeStamp || Date.now();
    if (now - lastWheel > PC_WHEEL_IDLE || Math.sign(dx) !== Math.sign(acc)) acc = 0;
    lastWheel = now;
    acc += dx;
    if (Math.abs(acc) >= PC_WHEEL_STEP) {   // at most one person per wheel event, so a big notch is still one step
      const d = Math.sign(acc);
      acc = 0;
      select(current + d);
    }
  }, { passive: false });

  renderWords();
  onThemeChange(section, () => renderWords());
  root.appendChild(section);
  select(0);
  return section;
}
