import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRecordingDuration, formatRecordingSize } from '../src/recording-entry.js';

test('recording durations always render as HH:MM:SS for column alignment', () => {
  assert.equal(formatRecordingDuration(1_000), '00:00:01');
  assert.equal(formatRecordingDuration(83_000), '00:01:23');
  assert.equal(formatRecordingDuration(3_600_000), '01:00:00');
  assert.equal(formatRecordingDuration(45_296_000), '12:34:56');
  assert.equal(formatRecordingDuration(0), '—');
  assert.equal(formatRecordingDuration(null), '—');
  assert.equal(formatRecordingDuration(undefined), '—');
  assert.equal(formatRecordingDuration(500), '00:00:01');
});

test('recording sizes keep one decimal above a kilobyte', () => {
  assert.equal(formatRecordingSize(999), '999 B');
  assert.equal(formatRecordingSize(2048), '2.0 KB');
  assert.equal(formatRecordingSize(3 * 1048576), '3.0 MB');
});
