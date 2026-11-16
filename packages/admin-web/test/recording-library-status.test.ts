import assert from 'node:assert/strict';
import test from 'node:test';
import { recordingStatus, recordingStatusLabel } from '../src/recording-entry.js';

test('recording files resolve to the four operator-facing states', () => {
  assert.equal(recordingStatus('pending'), 'pending');
  assert.equal(recordingStatus('syncing'), 'syncing');
  assert.equal(recordingStatus('synced'), 'synced');
  assert.equal(recordingStatus('failed'), 'failed');
  assert.equal(recordingStatus('identity_conflict'), 'failed');
  assert.equal(recordingStatus('blocked'), 'failed');
  assert.equal(recordingStatus('canceled'), 'failed');
});

test('every displayed recording state has a label', () => {
  for (const status of ['pending', 'syncing', 'synced', 'failed'] as const) {
    assert.match(recordingStatusLabel(status), /^[A-Z][a-z]+$/);
  }
  assert.deepEqual(['pending', 'syncing', 'synced', 'failed'].map((status) => recordingStatusLabel(status as never)), ['Pending', 'Syncing', 'Synced', 'Failed']);
});
