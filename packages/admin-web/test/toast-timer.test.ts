import assert from 'node:assert/strict';
import test from 'node:test';
import { startToastCountdown } from '../src/toast-timer.js';

test('a transient message dismisses itself after its duration', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let dismissed = 0;
  const countdown = startToastCountdown(3000, () => { dismissed += 1; });
  t.mock.timers.tick(2_999);
  assert.equal(dismissed, 0);
  t.mock.timers.tick(1);
  assert.equal(dismissed, 1);
  countdown.cancel();
});

test('holding the pointer on a message keeps the time it has left', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  let dismissed = 0;
  const countdown = startToastCountdown(3000, () => { dismissed += 1; }, () => clock);

  t.mock.timers.tick(1_000); clock = 1_000;
  countdown.pause();
  t.mock.timers.tick(30_000); clock = 31_000;
  assert.equal(dismissed, 0);

  countdown.resume();
  t.mock.timers.tick(1_999);
  assert.equal(dismissed, 0);
  t.mock.timers.tick(1);
  assert.equal(dismissed, 1);
});

test('pausing twice or resuming an elapsed message cannot dismiss it early', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  let dismissed = 0;
  const countdown = startToastCountdown(1_000, () => { dismissed += 1; }, () => clock);

  countdown.pause();
  countdown.pause();
  t.mock.timers.tick(5_000); clock = 5_000;
  assert.equal(dismissed, 0);

  countdown.resume();
  countdown.resume();
  t.mock.timers.tick(999);
  assert.equal(dismissed, 0);
  t.mock.timers.tick(1);
  assert.equal(dismissed, 1);
  countdown.resume();
  assert.equal(dismissed, 1);
});

test('a cancelled countdown never dismisses', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let dismissed = 0;
  const countdown = startToastCountdown(500, () => { dismissed += 1; });
  countdown.cancel();
  t.mock.timers.tick(5_000);
  assert.equal(dismissed, 0);
});
