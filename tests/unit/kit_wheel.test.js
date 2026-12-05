// Screen kit: horizontal wheel to list steps (kit/js/wheel.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { wheelStepper } from '../../kit/js/wheel.js';

const ev = (deltaX, timeStamp, more = {}) => ({ deltaX, deltaY: 0, deltaMode: 0, shiftKey: false, timeStamp, ...more });

test('each separate notch is one step, however small (retina halves the reported pixels)', () => {
  const s = wheelStepper({ step: 40, idle: 200 });
  assert.deepEqual([ev(20, 0), ev(20, 300), ev(-20, 600), ev(3, 900)].map(s), [1, 1, -1, 1]);
});

test('one big notch is one step', () => {
  const s = wheelStepper();
  assert.equal(s(ev(400, 0)), 1);
});

test('a continuous spin steps once at once, then once per 40 px', () => {
  const s = wheelStepper({ step: 40, idle: 200 });
  const out = [];
  for (let i = 0; i < 12; i++) out.push(s(ev(10, i * 16)));   // 120 px in 10 px events
  assert.equal(out.filter(d => d === 1).length, 1 + Math.floor(110 / 40));
  assert.ok(out.every(d => d === 0 || d === 1));
});

test('turning back starts a new notch at once', () => {
  const s = wheelStepper();
  assert.deepEqual([s(ev(10, 0)), s(ev(10, 16)), s(ev(-10, 32))], [1, 0, -1]);
});

test('vertical wheel is left alone; Shift turns it horizontal; line mode is scaled', () => {
  const s = wheelStepper();
  assert.equal(s({ deltaX: 0, deltaY: 40, deltaMode: 0, shiftKey: false, timeStamp: 0 }), null);
  assert.equal(s({ deltaX: 2, deltaY: 40, deltaMode: 0, shiftKey: false, timeStamp: 0 }), null);
  assert.equal(s({ deltaX: 0, deltaY: -40, deltaMode: 0, shiftKey: true, timeStamp: 500 }), -1);
  const t = wheelStepper();
  assert.deepEqual([t(ev(1, 0, { deltaMode: 1 })), t(ev(1, 50, { deltaMode: 1 })), t(ev(2, 100, { deltaMode: 1 }))], [1, 0, 1]);
});
