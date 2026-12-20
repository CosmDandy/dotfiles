import assert from 'node:assert/strict';
import test from 'node:test';
import { MotionClock, motionFor } from '../motion.ts';

function fixture(t) {
  const clock = new MotionClock();
  let now = 0, timer;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (tick, delay) => {
    assert.equal(timer, undefined, 'one outstanding wake for every effect');
    timer = { tick, due: now + delay, unref() {} };
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', handle => { if (timer === handle) timer = undefined; });
  return {
    clock,
    get due() { return timer?.due; },
    advance(to) {
      now = to;
      if (timer && timer.due <= now) {
        const { tick } = timer;
        timer = undefined;
        tick();
      }
    },
  };
}

test('staggered waves share 30 Hz slots and every third slot includes the 10 Hz breath', t => {
  const sim = fixture(t);
  const { clock } = sim;
  const tui = { motionClock: clock };
  assert.equal(motionFor(tui), clock);
  const log = [];
  const pulse = () => { assert.ok(clock.ticking); log.push('pulse'); clock.request(pulse); };
  const fade = () => log.push('fade');
  const breath = () => log.push('breath');
  clock.request(breath, 'slow');
  assert.equal(sim.due, 100);
  sim.advance(8);
  clock.request(pulse);
  sim.advance(26);
  clock.request(fade);
  clock.request(fade);
  assert.equal(sim.due, 34);
  sim.advance(34);
  assert.deepEqual(log, ['pulse', 'fade']);
  assert.equal(sim.due, 67);
  sim.advance(67);
  assert.equal(sim.due, 100);
  sim.advance(100);
  assert.deepEqual(log, ['pulse', 'fade', 'pulse', 'breath', 'pulse']);
  assert.equal(clock.ticking, false);
  sim.advance(476);
  assert.equal(log.length, 6, 'late frames are not replayed');
  assert.equal(sim.due, 500);
  clock.cancel(pulse);
  assert.equal(sim.due, undefined);
});

test('a held copy check sleeps until its fade; earlier work preempts it without an extra timer', t => {
  const sim = fixture(t);
  const { clock } = sim;
  const seen = [];
  const fade = () => seen.push('fade');
  const wave = () => seen.push('wave');
  sim.advance(1231);
  clock.request(fade, 769);
  assert.equal(sim.due, 2000);
  clock.request(wave);
  sim.advance(1235);
  assert.deepEqual(seen, ['wave']);
  assert.equal(sim.due, 2000);
  sim.advance(2000);
  assert.deepEqual(seen, ['wave', 'fade']);
  assert.equal(sim.due, undefined);
});

test('hidden and suspended screens sleep independently, then resume on the current frame', t => {
  const sim = fixture(t);
  const { clock } = sim;
  let draws = 0;
  const tick = () => { draws++; clock.request(tick); };
  clock.request(tick);
  clock.setHidden(true);
  clock.pause(true);
  clock.setHidden(false);
  assert.equal(sim.due, undefined);
  sim.advance(3400);
  clock.pause(false);
  sim.advance(3401);
  assert.equal(draws, 1);
  clock.setHidden(true);
  clock.request(tick);
  assert.equal(sim.due, undefined);
  clock.cancel(tick);
  clock.setHidden(false);
  assert.equal(sim.due, undefined);
});
