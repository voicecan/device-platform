import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPlaybackTime } from '../src/playback-time.js';

test('player times always render as HH:MM:SS', () => {
  assert.equal(formatPlaybackTime(0), '00:00:00');
  assert.equal(formatPlaybackTime(5), '00:00:05');
  assert.equal(formatPlaybackTime(83), '00:01:23');
  assert.equal(formatPlaybackTime(3_600), '01:00:00');
  assert.equal(formatPlaybackTime(45_296), '12:34:56');
  assert.equal(formatPlaybackTime(Number.NaN), '00:00:00');
  assert.equal(formatPlaybackTime(-4), '00:00:00');
});
