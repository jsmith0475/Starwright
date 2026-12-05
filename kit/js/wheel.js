// Screen kit: turns a horizontal wheel (the MX thumb wheel, a trackpad swipe, or Shift+wheel) into list steps.
//   wheelStepper({ step = 40, idle = 200 }) -> fn(wheelEvent) returning -1 or +1 to step, 0 to do nothing, or
//   null when the event is not horizontal (leave it alone so the list scrolls as usual).
// The first event after a pause of `idle` ms (or a change of direction) steps at once, whatever its size, so one
// notch is always one step: Chrome reports a notch as fewer CSS pixels on a retina screen, and a slow notch must not
// be lost. While the wheel keeps turning, each further `step` px of travel steps once more, and one event never
// steps more than once, so a big notch is still one step.
export function wheelStepper({ step = 40, idle = 200 } = {}) {
  let acc = 0, last = -Infinity;
  return e => {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    let dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (!dx && e.shiftKey) dx = dy;
    if (!dx || (Math.abs(dx) < Math.abs(dy) && !e.shiftKey)) return null;
    const now = typeof e.timeStamp === 'number' ? e.timeStamp : Date.now();
    const fresh = now - last > idle || Math.sign(dx) !== Math.sign(acc || dx);
    last = now;
    if (fresh) { acc = 0; return Math.sign(dx); }
    acc += dx;
    if (Math.abs(acc) >= step) { acc = 0; return Math.sign(dx); }
    return 0;
  };
}
