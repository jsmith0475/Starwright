// Screen kit: invented travellers (kit/js/people.js). Same seed, same people; plain fields only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePeople, PEOPLE_GIVEN, PEOPLE_FAMILY, PEOPLE_HOMES, PEOPLE_TRADES } from '../../kit/js/people.js';

const FIELDS = ['id', 'given', 'family', 'age', 'trade', 'home', 'household', 'seat', 'notes'];

test('same seed gives an identical list', () => {
  assert.deepEqual(makePeople(42, 60), makePeople(42, 60));
  assert.deepEqual(makePeople('alpha', 30), makePeople('alpha', 30));
});

test('different seeds give different lists', () => {
  assert.notDeepEqual(makePeople(1, 20), makePeople(2, 20));
  assert.notDeepEqual(makePeople('a', 20), makePeople('b', 20));
});

test('count is honoured, including zero', () => {
  for (const n of [0, 1, 24, 200]) assert.equal(makePeople(7, n).length, n);
});

test('every person has exactly the plain fields', () => {
  for (const p of makePeople(3, 100)) assert.deepEqual(Object.keys(p).sort(), [...FIELDS].sort());
});

test('ages are whole numbers in 1..95, households 1..6', () => {
  for (const p of makePeople(99, 500)) {
    assert.ok(Number.isInteger(p.age) && p.age >= 1 && p.age <= 95, `age ${p.age}`);
    assert.ok(Number.isInteger(p.household) && p.household >= 1 && p.household <= 6, `household ${p.household}`);
  }
});

test('ids are unique, seats are unique and well formed or null', () => {
  const ps = makePeople(5, 250);
  assert.equal(new Set(ps.map(p => p.id)).size, ps.length);
  const seats = ps.map(p => p.seat).filter(s => s !== null);
  assert.equal(new Set(seats).size, seats.length);
  for (const s of seats) assert.match(s, /^[A-H]-\d{2}$/);
  assert.ok(seats.length > 0 && seats.length < ps.length, 'some people have seats and some do not');
});

test('full names do not repeat in a list of a few hundred', () => {
  for (const seed of [1, 7, 'roster']) {
    const names = makePeople(seed, 300).map(p => p.given + ' ' + p.family);
    assert.equal(new Set(names).size, names.length);
  }
});

test('no field ranks, scores or picks people', () => {
  const bad = /score|rank|priority|eligib|select|chosen|status|tier|grade|weight/i;
  for (const p of makePeople(11, 50)) for (const k of Object.keys(p)) assert.ok(!bad.test(k), `field ${k}`);
});

test('every name, home and trade comes from the lists', () => {
  for (const p of makePeople(2024, 400)) {
    assert.ok(PEOPLE_GIVEN.includes(p.given), p.given);
    assert.ok(PEOPLE_FAMILY.includes(p.family), p.family);
    assert.ok(PEOPLE_HOMES.includes(p.home), p.home);
    const trade = p.trade.replace(/^retired /, '');
    assert.ok(['preschool', 'school'].includes(trade) || PEOPLE_TRADES.includes(trade), p.trade);
  }
});

test('the lists are broad and have no repeats', () => {
  for (const list of [PEOPLE_GIVEN, PEOPLE_FAMILY]) {
    assert.ok(list.length >= 38, 'about 40 names');
    assert.equal(new Set(list).size, list.length);
  }
});
